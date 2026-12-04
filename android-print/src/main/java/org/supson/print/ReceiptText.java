package org.supson.print;

import java.text.Normalizer;
import java.util.Base64;

/** Strict plain-text receipt envelope shared by the PWA; never transports raw printer commands. */
final class ReceiptText {
    static final String PREFIX = "SUPSON-RECEIPT/1\n";
    private static final String PREFIX_V2 = "SUPSON-RECEIPT/2\n";
    private static final String LOGO_PREFIX = "LOGO/1 ";
    private static final String UNPAID_WATERMARK = "ຍັງບໍ່ໄດ້ຈ່າຍ / NOT PAID";
    static final int LOGO_WIDTH = 192;
    private static final int LOGO_ROW_BYTES = LOGO_WIDTH / 8;
    private static final int MAX_LOGO_HEIGHT = 96;
    private static final int MAX_BODY_CODE_POINTS = 3000;
    private static final int MAX_LINES = 70;

    enum Kind { LEGACY, PAID, PREVIEW }

    static final class Logo {
        final int height;
        private final byte[] pixels;

        private Logo(int height, byte[] pixels) {
            this.height = height;
            this.pixels = pixels;
        }

        boolean isBlack(int x, int y) {
            return (pixels[y * LOGO_ROW_BYTES + x / 8] & (0x80 >>> (x % 8))) != 0;
        }
    }

    static final class Envelope {
        final Kind kind;
        final String body;
        final Logo logo;

        private Envelope(Kind kind, String body, Logo logo) {
            this.kind = kind;
            this.body = body;
            this.logo = logo;
        }

        String printText() {
            return kind == Kind.PREVIEW ? UNPAID_WATERMARK + "\n" + body + "\n" + UNPAID_WATERMARK : body;
        }
    }

    static String parse(CharSequence input) {
        return parseEnvelope(input).printText();
    }

    static Envelope parseEnvelope(CharSequence input) {
        if (input == null || input.length() > 10000) {
            throw new IllegalArgumentException("Missing or oversized Supson receipt.");
        }
        String text = input.toString().replace("\r\n", "\n");
        Kind kind = Kind.LEGACY;
        Logo logo = null;
        if (text.startsWith(PREFIX_V2)) {
            text = text.substring(PREFIX_V2.length());
            int separator = text.indexOf('\n');
            if (separator < 0) throw new IllegalArgumentException("Receipt type is missing.");
            String type = text.substring(0, separator);
            if ("PAID".equals(type)) kind = Kind.PAID;
            else if ("PREVIEW".equals(type)) kind = Kind.PREVIEW;
            else throw new IllegalArgumentException("Receipt type is unsupported.");
            text = text.substring(separator + 1);
            if (text.startsWith(LOGO_PREFIX)) {
                separator = text.indexOf('\n');
                if (separator < 0) throw new IllegalArgumentException("Receipt logo has no text body.");
                logo = parseLogo(text.substring(LOGO_PREFIX.length(), separator));
                text = text.substring(separator + 1);
            }
        } else if (text.startsWith(PREFIX)) {
            text = text.substring(PREFIX.length());
        } else {
            throw new IllegalArgumentException("Choose Share receipt or Copy receipt in Supson POS.");
        }
        String body = Normalizer.normalize(text, Normalizer.Form.NFC);
        for (int i = 0; i < body.length();) {
            int point = body.codePointAt(i);
            if (point != '\n' && (Character.isISOControl(point) ||
                (point >= 0x202a && point <= 0x202e) || (point >= 0x2066 && point <= 0x2069))) {
                throw new IllegalArgumentException("Receipt contains unsupported control characters.");
            }
            i += Character.charCount(point);
        }
        body = body.trim();
        if (body.isEmpty() || body.codePointCount(0, body.length()) > MAX_BODY_CODE_POINTS
            || body.split("\n", -1).length > MAX_LINES) {
            throw new IllegalArgumentException("Receipt is empty or too long. Check it in Supson POS.");
        }
        return new Envelope(kind, body, logo);
    }

    private static Logo parseLogo(String line) {
        int split = line.indexOf(' ');
        if (split < 1 || split > 2 || !line.substring(0, split).matches("[1-9][0-9]?")) {
            throw new IllegalArgumentException("Invalid receipt logo height.");
        }
        int height = Integer.parseInt(line.substring(0, split));
        String encoded = line.substring(split + 1);
        // Each 24-byte row is exactly 32 Base64 characters, with no padding needed.
        if (height > MAX_LOGO_HEIGHT || encoded.length() != height * 32) {
            throw new IllegalArgumentException("Receipt logo is too large or incomplete.");
        }
        byte[] pixels = Base64.getDecoder().decode(encoded);
        if (pixels.length != height * LOGO_ROW_BYTES) {
            throw new IllegalArgumentException("Invalid receipt logo pixels.");
        }
        return new Logo(height, pixels);
    }

    private ReceiptText() {}
}
