package org.supson.print;

import java.util.Arrays;
import java.util.Base64;

final class ReceiptProtocolTest {
    private static int passed;

    public static void main(String[] args) {
        check(ReceiptText.parse("SUPSON-RECEIPT/1\nໂຕະ 07\nລວມ 85,000 ₭").equals("ໂຕະ 07\nລວມ 85,000 ₭"), "Lao and LAK retained");
        check(ReceiptText.parse("SUPSON-RECEIPT/1\r\nline1\r\nline2\n").equals("line1\nline2"), "Normalizes standard line breaks");
        rejected(() -> ReceiptText.parse("Random text"), "Requires prefix");
        rejected(() -> ReceiptText.parse(null), "Rejects empty share");
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/1\n   "), "Rejects empty body");
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/1\n" + (char)27 + "@"), "Rejects raw ESC command");
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/1\n" + (char)0x202e + "05"), "Rejects bidi override");
        char[] huge = new char[3100]; Arrays.fill(huge, 'X');
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/1\n" + new String(huge)), "Rejects excessive body");
        char[] manyLines = new char[72]; Arrays.fill(manyLines, '\n');
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/1\nx" + new String(manyLines) + "y"), "Rejects excessive lines");
        String paid = "SUPSON-RECEIPT/2\nPAID\n";
        String preview = "SUPSON-RECEIPT/2\nPREVIEW\n";
        ReceiptText.Envelope paidReceipt = ReceiptText.parseEnvelope(paid + "ເລກບິນ 07");
        check(paidReceipt.kind == ReceiptText.Kind.PAID && paidReceipt.logo == null, "V2 paid envelope without logo");
        String quote = ReceiptText.parse(preview + "85,000 ₭");
        check(quote.startsWith("ຍັງບໍ່ໄດ້ຈ່າຍ / NOT PAID\n"), "Preview has app-supplied opening watermark");
        check(quote.endsWith("\nຍັງບໍ່ໄດ້ຈ່າຍ / NOT PAID"), "Preview has app-supplied closing watermark");
        check(!paidReceipt.printText().contains("NOT PAID"), "Paid receipt is not a preview");
        check(ReceiptText.parseEnvelope(ReceiptText.PREFIX + "85,000 ₭").kind == ReceiptText.Kind.LEGACY, "V1 remains compatible");
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/2\nTEST\nApproved?"), "No share can set built-in cutter-test mode");
        rejected(() -> ReceiptText.parse("SUPSON-RECEIPT/2\n"), "Rejects missing receipt kind");
        byte[] logoBytes = new byte[24 * 2];
        logoBytes[0] = (byte) 0x80; logoBytes[23] = (byte) 0x01; logoBytes[24] = (byte) 0x40;
        String logo = "LOGO/1 2 " + Base64.getEncoder().encodeToString(logoBytes) + "\n";
        ReceiptText.Envelope withLogo = ReceiptText.parseEnvelope(preview + logo + "ໂຕະ 07");
        check(withLogo.logo.height == 2 && withLogo.logo.isBlack(0, 0) && withLogo.logo.isBlack(191, 0)
            && !withLogo.logo.isBlack(1, 0) && withLogo.logo.isBlack(1, 1), "Logo row stride and MSB packing");
        check(!withLogo.body.contains("LOGO/1"), "Logo metadata excluded from receipt text");
        rejected(() -> ReceiptText.parse(paid + logo.replace(" 2 ", " 97 ") + "Paid"), "Rejects logo above allowed height");
        rejected(() -> ReceiptText.parse(paid + logo.replace(" 2 ", " 1 ") + "Paid"), "Rejects mismatched logo length");
        rejected(() -> ReceiptText.parse(paid + "LOGO/1 2 https://example.test/logo.png\nPaid"), "Rejects logo URL");
        rejected(() -> ReceiptText.parse(paid + logo + (char) 27 + "p"), "Logo cannot bypass control-character checks");
        rejected(() -> ReceiptText.parse(paid + logo.trim()), "Rejects logo with no body");
        int[] pixels = {0xff000000, 0xffffffff, 0x00000000, 0xff000000, 0xffffffff, 0xff000000, 0xffffffff, 0xff000000};
        byte[] result = EscPos.raster(8, 1, pixels);
        check(Arrays.equals(result, new byte[]{29, 118, 48, 0, 1, 0, 1, 0, (byte)0x95}), "ESC/POS raster header and MSB pixel packing");
        int[] wide = new int[576 * 96]; Arrays.fill(wide, 0xffffffff);
        byte[] banner = EscPos.raster(576, 96, wide);
        check(banner.length == 8 + 72 * 96 && banner[4] == 72 && banner[6] == 96, "80 mm strip dimensions encoded");
        check(banner[8] == 0 && banner[banner.length - 1] == 0, "White strip stays clear");
        rejected(() -> EscPos.raster(9, 1, new int[9]), "Rejects width not divisible by 8");
        rejected(() -> EscPos.raster(384, 97, new int[384 * 97]), "Rejects excessive height per strip");
        check(EscPos.raster(384, 1, new int[384])[4] == 48, "58 mm width encoded");
        byte[] manual = {10, 10, 10};
        check(PrinterProfile.read("unrecognized") == PrinterProfile.LEGACY_58, "Unknown profile falls back conservatively");
        check(PrinterProfile.M804_CANDIDATE.dots == 576 && PrinterProfile.COMPACT_80.dots == 512,
            "M804 and compact width distinct");
        for (PrinterProfile p : PrinterProfile.values()) {
            check(EscPos.raster(p.dots, 1, new int[p.dots])[4] == p.dots / 8,
                p.name() + " row profile encoding");
            check(Arrays.equals(p.tail(PrinterProfile.CUT_OFF, true, true), manual), p.name() + " cutter off never emits cut");
            check(Arrays.equals(p.tail(0, false, false), manual), p.name() + " unverified sale retains feed-only");
            check(Arrays.equals(p.tail(255, true, true), manual), p.name() + " invalid cut feed retains feed-only");
            for (int units : new int[]{0, 16, 32}) {
                byte[] expected = p.allowsCut ? new byte[]{29, 86, 66, (byte)units} : manual;
                check(Arrays.equals(p.tail(units, true, false), expected), p.name() + " explicit test cut " + units);
                check(Arrays.equals(p.tail(units, false, true), expected), p.name() + " verified receipt cut " + units);
            }
        }
        check(!PrinterProfile.cutSettingId(PrinterProfile.COMPACT_80, 0)
            .equals(PrinterProfile.cutSettingId(PrinterProfile.M804_CANDIDATE, 0)), "Cut verifications cannot carry across paper profiles");
        check(!PrinterProfile.cutSettingId(PrinterProfile.M804_CANDIDATE, 16)
            .equals(PrinterProfile.cutSettingId(PrinterProfile.M804_CANDIDATE, 32)), "Cut verifications cannot carry across feed changes");
        System.out.println(passed + " Android receipt, raster and cutter/profile assertions passed.");
    }

    private static void rejected(Runnable test, String label) {
        try { test.run(); } catch (IllegalArgumentException expected) { passed++; return; }
        throw new AssertionError(label);
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
        passed++;
    }
}
