package org.supson.print;

import java.util.Arrays;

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
