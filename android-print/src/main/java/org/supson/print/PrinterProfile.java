package org.supson.print;

/** Wire-format candidate profiles. No profile asserts that physical hardware passed. */
enum PrinterProfile {
    LEGACY_58(384, false, "58 mm · 384 dots"),
    COMPACT_80(512, true, "80 mm · 512 dots (compact)"),
    STANDARD_80(576, true, "80 mm · 576 dots"),
    M804_CANDIDATE(576, true, "DPDA M804 candidate · 80 mm / 576 dots");

    static final int CUT_OFF = -1;
    final int dots;
    final boolean allowsCut;
    final String label;

    PrinterProfile(int dots, boolean allowsCut, String label) {
        this.dots = dots;
        this.allowsCut = allowsCut;
        this.label = label;
    }

    static boolean isAllowedFeed(int feed) {
        return feed == 0 || feed == 16 || feed == 32;
    }

    static PrinterProfile read(String key) {
        if (key != null) {
            try { return valueOf(key); }
            catch (IllegalArgumentException ignored) { }
        }
        return LEGACY_58;
    }

    static String cutSettingId(PrinterProfile profile, int feed) {
        return profile.name() + ":" + feed;
    }

    /** Sample may test a candidate with explicit confirmation. Regular receipts require physical signoff. */
    boolean emitCut(int feed, boolean sample, boolean operatorPhysicallyVerified) {
        return allowsCut && isAllowedFeed(feed) && (sample || operatorPhysicallyVerified);
    }

    byte[] tail(int feed, boolean sample, boolean operatorPhysicallyVerified) {
        if (emitCut(feed, sample, operatorPhysicallyVerified)) {
            // ESC/POS GS V 66 n: feed to cut position plus n printer motion units, then partial cut.
            return new byte[]{0x1d, 0x56, 66, (byte)feed};
        }
        return new byte[]{0x0a, 0x0a, 0x0a};
    }
}
