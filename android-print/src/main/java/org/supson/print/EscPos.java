package org.supson.print;

import java.io.ByteArrayOutputStream;

/** Encodes ESC/POS GS v 0 raster strips; PrinterProfile owns the optional cut tail. */
final class EscPos {
    static final int STRIP_HEIGHT = 96;
    static final int MAX_RECEIPT_HEIGHT = 5000;

    static byte[] raster(int width, int height, int[] argb) {
        if (width <= 0 || width > 576 || (width % 8) != 0 || height <= 0 ||
            height > STRIP_HEIGHT || argb.length != width * height) {
            throw new IllegalArgumentException("Unsupported raster dimensions");
        }
        int widthBytes = width / 8;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(8 + widthBytes * height);
        bytes.write(0x1D); bytes.write(0x76); bytes.write(0x30); bytes.write(0);
        bytes.write(widthBytes & 255); bytes.write((widthBytes >> 8) & 255);
        bytes.write(height & 255); bytes.write((height >> 8) & 255);
        for (int y = 0; y < height; y++) {
            for (int x = 0; x < width; x += 8) {
                int packed = 0;
                for (int i = 0; i < 8; i++) {
                    int px = argb[y * width + x + i];
                    int alpha = px >>> 24;
                    int color = (299 * ((px >> 16) & 255) + 587 * ((px >> 8) & 255) + 114 * (px & 255)) / 1000;
                    int onWhite = (alpha * color + (255 - alpha) * 255) / 255;
                    if (onWhite < 150) packed |= 1 << (7 - i);
                }
                bytes.write(packed);
            }
        }
        return bytes.toByteArray();
    }

    private EscPos() {}
}
