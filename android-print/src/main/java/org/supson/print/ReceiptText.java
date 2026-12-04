package org.supson.print;

import java.text.Normalizer;

/** Strict plain-text receipt envelope shared by the PWA; never transports raw printer commands. */
final class ReceiptText {
    static final String PREFIX = "SUPSON-RECEIPT/1\n";
    private static final int MAX_BODY_CODE_POINTS = 3000;
    private static final int MAX_LINES = 70;

    static String parse(CharSequence input) {
        if (input == null || input.length() > 6500) {
            throw new IllegalArgumentException("Missing or oversized Supson receipt.");
        }
        String text = input.toString().replace("\r\n", "\n");
        if (!text.startsWith(PREFIX)) {
            throw new IllegalArgumentException("Choose Share receipt or Copy receipt in Supson POS.");
        }
        String body = Normalizer.normalize(text.substring(PREFIX.length()), Normalizer.Form.NFC);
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
        return body;
    }

    private ReceiptText() {}
}
