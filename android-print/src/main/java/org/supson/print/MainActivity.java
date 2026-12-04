package org.supson.print;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothSocket;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.text.Layout;
import android.text.StaticLayout;
import android.text.TextPaint;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ImageView;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

public final class MainActivity extends Activity {
    private static final UUID SPP = UUID.fromString("00001101-0000-1000-8000-00805f9b34fb");
    private static final int BT_PERMISSION = 19;
    private static final String SAMPLE = "SUPSON POS • ໃບທົດລອງ\nຮ້ານ ກັງຫັນວັນເລ່\nໂຕະ 07 · ເລກບິນ TEST\n---------------------------\nໄກ່ທອດ × 2\nເຂົ້າໜຽວ × 1\n\nລວມ 85,000 ₭\nທົດລອງ · NOT A SALE";
    private static final int INK = Color.rgb(35, 35, 50);
    private static final int CREAM = Color.rgb(255, 248, 240);
    private static final int LILAC = Color.rgb(220, 210, 255);
    private static final int MINT = Color.rgb(190, 236, 207);
    private static final int SKY = Color.rgb(204, 231, 255);
    private static final int CORAL = Color.rgb(255, 199, 195);

    private final ExecutorService writer = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService deadline = Executors.newSingleThreadScheduledExecutor();
    private final AtomicBoolean active = new AtomicBoolean();
    private volatile BluetoothSocket activeSocket;
    private SharedPreferences preferences;
    private TextView preview;
    private ImageView previewLogo;
    private TextView selected;
    private TextView notice;
    private Button print;
    private Button width;
    private Button cut;
    private Button cutVerified;
    private Button paste;
    private Button sample;
    private Button choose;
    private BluetoothDevice printer;
    private String body;
    private ReceiptText.Logo draftLogo;
    private boolean sampleMode;
    private long draftRevision;
    private String pendingCutCheck;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        preferences = getSharedPreferences("supson_print", MODE_PRIVATE);
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(CREAM);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(18), dp(18), dp(18), dp(24));
        scroll.addView(root);
        setContentView(scroll);
        TextView header = label("Supson Print", 28);
        header.setTypeface(null, Typeface.BOLD);
        root.addView(header);
        root.addView(label("ຈຸດພິມໃບບິນ • Bluetooth receipt station", 16));
        selected = label("ຍັງບໍ່ເລືອກເຄື່ອງພິມ / No printer selected", 15);
        add(root, selected);
        choose = button(root, "ເລືອກເຄື່ອງພິມ / Choose paired printer", LILAC, this::selectPrinter);
        button(root, "ຕັ້ງຄ່າ Bluetooth / Open Bluetooth settings", SKY,
            () -> startActivity(new Intent(Settings.ACTION_BLUETOOTH_SETTINGS)));
        width = button(root, "", LILAC, this::widthDialog);
        cut = button(root, "", LILAC, this::cutDialog);
        cutVerified = button(root, "ຢືນຢັນຜົນຕັດ / Confirm paper cut test", MINT, this::confirmPhysicalCut);
        refreshProfile();
        paste = button(root, "ວາງໃບບິນ / Paste copied receipt", SKY, this::pasteReceipt);
        sample = button(root, "ໃບທົດລອງ / Load test receipt", SKY, () -> setDraft(SAMPLE, true, null));
        previewLogo = new ImageView(this);
        previewLogo.setAdjustViewBounds(true);
        previewLogo.setMaxWidth(dp(192));
        previewLogo.setContentDescription("Receipt logo");
        previewLogo.setVisibility(View.GONE);
        add(root, previewLogo);
        preview = label("Share a receipt from Supson POS or load a test receipt.", 17);
        preview.setPadding(dp(14), dp(12), dp(14), dp(12));
        preview.setBackground(panel(Color.WHITE));
        preview.setTextIsSelectable(true);
        add(root, preview);
        print = button(root, "ພິມ / Print reviewed receipt", MINT, this::confirmPrint);
        notice = label("No receipt has been sent.", 15);
        notice.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        notice.setPadding(dp(13), dp(10), dp(13), dp(10));
        notice.setBackground(panel(LILAC));
        add(root, notice);
        // Double-check printer is still bonded on cold start. Permission is only requested on user action.
        restorePrinter();
        refreshProfile();
        updateUi();
        if (state == null) handleShare(getIntent());
    }

    @Override protected void onNewIntent(Intent incoming) {
        super.onNewIntent(incoming);
        setIntent(incoming);
        handleShare(incoming);
    }

    @Override protected void onDestroy() {
        closeQuietly(activeSocket);
        writer.shutdownNow();
        deadline.shutdownNow();
        super.onDestroy();
    }

    private void handleShare(Intent incoming) {
        if (!Intent.ACTION_SEND.equals(incoming.getAction()) || !"text/plain".equals(incoming.getType())) return;
        CharSequence shared = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT);
        // Never open shared links, URIs, attachments, or a network connection.
        if (shared == null && incoming.getClipData() != null && incoming.getClipData().getItemCount() > 0)
            shared = incoming.getClipData().getItemAt(0).getText();
        readDraft(shared);
    }

    private void pasteReceipt() {
        ClipboardManager cb = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        ClipData clip = cb == null ? null : cb.getPrimaryClip();
        readDraft(clip != null && clip.getItemCount() > 0 ? clip.getItemAt(0).getText() : null);
    }

    private void readDraft(CharSequence text) {
        if (active.get()) { setNotice("A receipt is being sent. Share the next one after checking the paper.", true); return; }
        try {
            ReceiptText.Envelope receipt = ReceiptText.parseEnvelope(text);
            setDraft(receipt.printText(), false, receipt.logo);
        }
        catch (IllegalArgumentException e) {
            draftRevision++;
            body = null;
            sampleMode = false;
            updateLogo(null);
            preview.setText("No valid receipt loaded.");
            setNotice(e.getMessage(), true);
            updateUi();
        }
    }

    private void setDraft(String receipt, boolean test, ReceiptText.Logo logo) {
        if (active.get()) return;
        draftRevision++;
        body = receipt;
        sampleMode = test;
        updateLogo(logo);
        preview.setText(body);
        setNotice("ກວດໃບບິນກ່ອນພິມ / Review the preview before printing.", false);
        updateUi();
    }

    private void updateLogo(ReceiptText.Logo logo) {
        draftLogo = logo;
        if (logo == null) {
            previewLogo.setImageDrawable(null);
            previewLogo.setVisibility(View.GONE);
        } else {
            previewLogo.setImageBitmap(logoBitmap(logo));
            previewLogo.setVisibility(View.VISIBLE);
        }
    }

    private static Bitmap logoBitmap(ReceiptText.Logo logo) {
        int width = ReceiptText.LOGO_WIDTH;
        int[] pixels = new int[width * logo.height];
        for (int y = 0; y < logo.height; y++) {
            for (int x = 0; x < width; x++) {
                pixels[y * width + x] = logo.isBlack(x, y) ? Color.BLACK : Color.WHITE;
            }
        }
        return Bitmap.createBitmap(pixels, width, logo.height, Bitmap.Config.ARGB_8888);
    }

    private boolean hasConnect() {
        return Build.VERSION.SDK_INT < 31 || checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT)
            == PackageManager.PERMISSION_GRANTED;
    }

    private BluetoothAdapter adapter() {
        BluetoothManager bm = getSystemService(BluetoothManager.class);
        return bm == null ? null : bm.getAdapter();
    }

    private void restorePrinter() {
        if (!hasConnect()) return;
        String id = preferences.getString("printer", "");
        if (id.isEmpty()) return;
        BluetoothAdapter adapter = adapter();
        if (adapter == null) return;
        try {
            for (BluetoothDevice device : adapter.getBondedDevices()) {
                if (id.equals(device.getAddress()) && device.getType() != BluetoothDevice.DEVICE_TYPE_LE) {
                    printer = device;
                    selected.setText("Printer: " + displayName(device));
                    return;
                }
            }
        } catch (SecurityException ignored) {
            // Permission may have been revoked since checking it.
        }
    }

    private void selectPrinter() {
        if (active.get()) return;
        if (!hasConnect()) {
            requestPermissions(new String[]{Manifest.permission.BLUETOOTH_CONNECT}, BT_PERMISSION);
            return;
        }
        BluetoothAdapter adapter = adapter();
        if (adapter == null) { setNotice("Bluetooth is unavailable on this Android device.", true); return; }
        try {
            if (!adapter.isEnabled()) { setNotice("Turn on Bluetooth and pair the printer in Settings.", true); return; }
            List<BluetoothDevice> devices = new ArrayList<>();
            for (BluetoothDevice d : adapter.getBondedDevices()) {
                // This build uses Classic RFCOMM. An explicitly LE-only device isn't offered.
                if (d.getType() != BluetoothDevice.DEVICE_TYPE_LE) devices.add(d);
            }
            if (devices.isEmpty()) { setNotice("No Classic-compatible paired device found. Pair the printer in Bluetooth settings first.", true); return; }
            devices.sort(Comparator.comparing(this::displayName));
            String[] choices = new String[devices.size()];
            for (int i = 0; i < choices.length; i++) choices[i] = displayName(devices.get(i));
            new AlertDialog.Builder(this).setTitle("ເລືອກເຄື່ອງພິມ / Paired printer")
                .setItems(choices, (dialog, index) -> {
                    printer = devices.get(index);
                    pendingCutCheck = null;
                    preferences.edit().putString("printer", printer.getAddress()).apply();
                    selected.setText("Printer: " + choices[index]);
                    setNotice("Printer selected. Use the test receipt before a paid sale.", false);
                    refreshProfile();
                    updateUi();
                }).setNegativeButton("Cancel", null).show();
        } catch (SecurityException e) { setNotice("Bluetooth permission was denied or revoked.", true); }
    }

    @Override public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == BT_PERMISSION) {
            if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) selectPrinter();
            else setNotice("Nearby devices permission is needed only to connect to your paired printer.", true);
        }
    }

    private String displayName(BluetoothDevice d) {
        String name = d.getName();
        String addr = d.getAddress();
        return (name == null || name.trim().isEmpty() ? "Paired device" : name) +
            " (…" + addr.substring(Math.max(0, addr.length() - 5)) + ")";
    }

    private String deviceKey(BluetoothDevice device) {
        return device == null ? "none" : device.getAddress();
    }

    private PrinterProfile profile(BluetoothDevice device) {
        return PrinterProfile.read(preferences.getString("profile." + deviceKey(device), ""));
    }

    private int cutFeed(BluetoothDevice device) {
        return preferences.getInt("cutFeed." + deviceKey(device), PrinterProfile.CUT_OFF);
    }

    private boolean isCutVerified(BluetoothDevice device, PrinterProfile profile, int feed) {
        return device != null && profile.allowsCut && PrinterProfile.isAllowedFeed(feed) &&
            PrinterProfile.cutSettingId(profile, feed).equals(preferences.getString("cutVerified." + deviceKey(device), ""));
    }

    private void refreshProfile() {
        PrinterProfile profile = profile(printer);
        int feed = cutFeed(printer);
        width.setText("Paper profile: " + profile.label + " ▾");
        String cutText = profile.allowsCut && PrinterProfile.isAllowedFeed(feed)
            ? (isCutVerified(printer, profile, feed) ? "Partial · operator tested" : "Partial · test only") + " (" + feed + ")"
            : "Off · feed only";
        cut.setText("Auto cut: " + cutText + " ▾");
    }

    private void widthDialog() {
        if (active.get() || printer == null) return;
        PrinterProfile[] options = PrinterProfile.values();
        String[] labels = new String[options.length];
        for (int i = 0; i < options.length; i++) labels[i] = options[i].label;
        new AlertDialog.Builder(this).setTitle("Printer profile / ຂະໜາດເຈ້ຍ")
            .setItems(labels, (dialog, which) -> {
                String key = deviceKey(printer);
                if (profile(printer) != options[which]) {
                    preferences.edit().putString("profile." + key, options[which].name())
                        .remove("cutFeed." + key).remove("cutVerified." + key).apply();
                    pendingCutCheck = null;
                }
                refreshProfile();
                updateUi();
            }).setNegativeButton("Cancel", null).show();
    }

    private void cutDialog() {
        if (active.get() || printer == null || !profile(printer).allowsCut) return;
        String[] labels = {"Off · tear by hand", "Partial cut test · feed 0",
            "Partial cut test · feed 16", "Partial cut test · feed 32"};
        int[] values = {PrinterProfile.CUT_OFF, 0, 16, 32};
        new AlertDialog.Builder(this).setTitle("ESC/POS cutter profile")
            .setItems(labels, (dialog, index) -> {
                if (index == 0) { chooseCutFeed(values[index]); return; }
                new AlertDialog.Builder(this).setTitle("Enable a test cut?")
                    .setMessage("Only use this for a paired ESC/POS receipt printer with a working built-in cutter. First print a successful feed-only sample on this width. The M804 is a candidate, not a verified model. Your next test receipt can request one partial cut. Sales will still feed only until you confirm seeing the cut.")
                    .setNegativeButton("Cancel", null)
                    .setPositiveButton("Allow test cut", (d, which) -> chooseCutFeed(values[index])).show();
            }).setNegativeButton("Cancel", null).show();
    }

    private void chooseCutFeed(int feed) {
        String key = deviceKey(printer);
        preferences.edit().putInt("cutFeed." + key, feed).remove("cutVerified." + key).apply();
        pendingCutCheck = null;
        refreshProfile();
        updateUi();
        setNotice(feed == PrinterProfile.CUT_OFF ? "Cut off. The printer feeds paper only."
            : "Load a test receipt, send it, and confirm the actual paper cut before using it on sales.", false);
    }

    private String currentCutEvidenceKey(BluetoothDevice device, PrinterProfile profile, int feed) {
        return deviceKey(device) + "|" + PrinterProfile.cutSettingId(profile, feed);
    }

    private void confirmPhysicalCut() {
        if (printer == null || active.get()) return;
        PrinterProfile profile = profile(printer);
        int feed = cutFeed(printer);
        String expected = currentCutEvidenceKey(printer, profile, feed);
        if (!expected.equals(pendingCutCheck) || !profile.allowsCut || !PrinterProfile.isAllowedFeed(feed)) return;
        new AlertDialog.Builder(this).setTitle("Confirm physical test cut")
            .setMessage("Confirm only if you saw a complete, readable test receipt and an actual clean partial cut from this printer at this setting.")
            .setNegativeButton("Not yet", null)
            .setPositiveButton("I saw the paper cut", (d, which) -> {
                if (!expected.equals(currentCutEvidenceKey(printer, profile(printer), cutFeed(printer)))
                    || !expected.equals(pendingCutCheck)) return;
                preferences.edit().putString("cutVerified." + deviceKey(printer),
                    PrinterProfile.cutSettingId(profile, feed)).apply();
                pendingCutCheck = null;
                refreshProfile();
                updateUi();
                setNotice("Operator test recorded. Future receipts request one partial cut on this printer.", false);
            }).show();
    }

    private void confirmPrint() {
        if (active.get() || body == null || printer == null) return;
        if (!hasConnect()) { selectPrinter(); return; }
        BluetoothAdapter adapter = adapter();
        try {
            if (adapter == null || !adapter.isEnabled() || printer.getBondState() != BluetoothDevice.BOND_BONDED) {
                setNotice("Printer no longer available. Check Bluetooth and select a paired printer.", true);
                return;
            }
            String hash = sha256(body);
            boolean repeated = !sampleMode && preferences.contains("sent." + hash);
            String msg = repeated ? "This receipt was already attempted on this device. Check the paper first. Print a duplicate only if you intend to."
                : "Send the shown receipt to " + displayName(printer) + "? Check that the printer is ready.";
            final String draft = repeated ? "ສຳເນົາ / DUPLICATE\n" + body : body;
            final long checkedRevision = draftRevision;
            final ReceiptText.Logo logo = draftLogo;
            final BluetoothDevice output = printer;
            final boolean isTest = sampleMode;
            final PrinterProfile profile = profile(output);
            final int feed = cutFeed(output);
            final boolean verified = isCutVerified(output, profile, feed);
            final boolean willCut = profile.emitCut(feed, isTest, verified);
            new AlertDialog.Builder(this).setTitle(repeated ? "Confirm duplicate" : "Confirm print")
                .setMessage(msg + (willCut ? "\nRequests one partial cut." : "\nFeeds paper only, no auto cut."))
                .setNegativeButton("Cancel", null)
                .setPositiveButton(repeated ? "Print duplicate" : "Print",
                    (d, w) -> {
                        if (checkedRevision != draftRevision || !output.equals(printer)
                            || profile != profile(printer) || feed != cutFeed(printer)
                            || verified != isCutVerified(printer, profile, feed)) {
                            setNotice("Receipt or printer changed. Review the current preview and confirm again.", true);
                            return;
                        }
                        send(output, profile, feed, verified, draft, hash, isTest, logo);
                    }).show();
        } catch (SecurityException e) { setNotice("Bluetooth permission was denied or revoked.", true); }
    }

    private void send(BluetoothDevice device, PrinterProfile profile, int feed,
                      boolean verified, String text, String hash, boolean isTest, ReceiptText.Logo logo) {
        if (!active.compareAndSet(false, true)) return;
        final int dots = profile.dots;
        if (isTest) pendingCutCheck = null;
        updateUi();
        setNotice("ກຳລັງສົ່ງ… / Sending…", false);
        writer.submit(() -> {
            String status;
            boolean warning;
            boolean attempted = false;
            Bitmap image = null;
            ScheduledFuture<?> timeout = null;
            AtomicBoolean expired = new AtomicBoolean();
            try {
                image = render(text, dots, logo);
                BluetoothSocket socket = device.createRfcommSocketToServiceRecord(SPP);
                activeSocket = socket;
                try (BluetoothSocket connection = socket) {
                    timeout = deadline.schedule(() -> {
                        expired.set(true);
                        closeQuietly(connection);
                    }, 18, TimeUnit.SECONDS);
                    connection.connect();
                    OutputStream stream = connection.getOutputStream();
                    if (!isTest && !saveAttempt(hash)) throw new IOException("Could not record print attempt");
                    attempted = true;
                    stream.write(new byte[]{0x1b, 0x40});
                    for (int y = 0; y < image.getHeight(); y += EscPos.STRIP_HEIGHT) {
                        int rows = Math.min(EscPos.STRIP_HEIGHT, image.getHeight() - y);
                        int[] pixels = new int[dots * rows];
                        image.getPixels(pixels, 0, dots, 0, y, dots, rows);
                        stream.write(EscPos.raster(dots, rows, pixels));
                    }
                    stream.write(profile.tail(feed, isTest, verified));
                    stream.flush();
                    if (expired.get()) throw new IOException("Timeout");
                }
                status = "ສົ່ງແລ້ວ • ກວດໃບບິນ / Sent, not confirmed. Check the physical receipt. Supson will not retry automatically.";
                warning = false;
            } catch (IllegalArgumentException e) {
                status = "Receipt cannot fit the selected printable dimensions. Shorten and review it in Supson POS.";
                warning = true;
            } catch (IOException | SecurityException e) {
                status = attempted ? "ບໍ່ຢືນຢັນ • ກວດເຈ້ຍ / Uncertain: paper may have printed partially or in full. Check printer before making a duplicate."
                    : "No bytes sent. Check printer power, pairing, usable paper, and ESC/POS Classic Bluetooth support.";
                warning = true;
            } finally {
                if (timeout != null) timeout.cancel(false);
                activeSocket = null;
                if (image != null) image.recycle();
                active.set(false);
            }
            final String message = status;
            final boolean error = warning;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                if (!error && isTest && profile.emitCut(feed, true, verified)) {
                    pendingCutCheck = currentCutEvidenceKey(device, profile, feed);
                    setNotice("Test sent. If you actually saw a readable receipt and a clean cut, tap Confirm paper cut test.", false);
                } else {
                    setNotice(message, error);
                }
                updateUi();
            });
        });
    }

    private boolean saveAttempt(String hash) {
        // Local hashes only, never receipt contents. Limit the duplicate reminder history.
        Map<String, Long> history = new HashMap<>();
        for (Map.Entry<String, ?> e : preferences.getAll().entrySet()) {
            if (e.getKey().startsWith("sent.") && e.getValue() instanceof Long)
                history.put(e.getKey(), (Long)e.getValue());
        }
        String key = "sent." + hash;
        history.put(key, System.currentTimeMillis());
        TreeMap<Long, List<String>> sorted = new TreeMap<>();
        for (Map.Entry<String, Long> e : history.entrySet())
            sorted.computeIfAbsent(e.getValue(), v -> new ArrayList<>()).add(e.getKey());
        SharedPreferences.Editor edit = preferences.edit().putLong(key, history.get(key));
        int trim = Math.max(0, history.size() - 80);
        for (List<String> group : sorted.values()) {
            for (String stale : group) {
                if (trim > 0 && !key.equals(stale)) { edit.remove(stale); trim--; }
            }
        }
        return edit.commit();
    }

    private static Bitmap render(String text, int width, ReceiptText.Logo logo) {
        TextPaint paint = new TextPaint(TextPaint.ANTI_ALIAS_FLAG);
        paint.setColor(Color.BLACK);
        paint.setTextSize(width == 384 ? 24f : 27f);
        // Android's native text shaping and font fallback render Lao combining marks before rasterization.
        paint.setTypeface(Typeface.create("sans-serif", Typeface.NORMAL));
        int inset = 10;
        StaticLayout.Builder layoutBuilder = StaticLayout.Builder.obtain(text, 0, text.length(), paint, width - inset * 2)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(4f, 1f).setIncludePad(true);
        if (Build.VERSION.SDK_INT >= 28) layoutBuilder.setUseLineSpacingFromFallbacks(true);
        StaticLayout layout = layoutBuilder.build();
        int logoSpace = logo == null ? 0 : logo.height + inset;
        int height = layout.getHeight() + inset * 2 + logoSpace;
        if (height > EscPos.MAX_RECEIPT_HEIGHT) throw new IllegalArgumentException("Receipt too tall");
        Bitmap image = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(image);
        canvas.drawColor(Color.WHITE);
        if (logo != null) {
            Bitmap mark = logoBitmap(logo);
            try {
                canvas.drawBitmap(mark, (width - ReceiptText.LOGO_WIDTH) / 2f, inset, null);
            } finally {
                mark.recycle();
            }
        }
        canvas.translate(inset, inset + logoSpace);
        layout.draw(canvas);
        return image;
    }

    private static String sha256(String text) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(hash.length * 2);
            for (byte b : hash) {
                hex.append(Character.forDigit((b & 255) >>> 4, 16));
                hex.append(Character.forDigit(b & 15, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }

    private static void closeQuietly(BluetoothSocket socket) {
        if (socket == null) return;
        try { socket.close(); } catch (IOException ignored) { }
    }

    private void updateUi() {
        boolean enabled = !active.get();
        choose.setEnabled(enabled);
        width.setEnabled(enabled && printer != null);
        cut.setEnabled(enabled && printer != null && profile(printer).allowsCut);
        cutVerified.setVisibility(pendingCutCheck == null ? View.GONE : View.VISIBLE);
        cutVerified.setEnabled(enabled && pendingCutCheck != null);
        sample.setEnabled(enabled);
        paste.setEnabled(enabled);
        print.setEnabled(enabled && body != null && printer != null);
    }

    private void setNotice(String value, boolean warning) {
        notice.setText(value);
        notice.setBackground(panel(warning ? CORAL : LILAC));
    }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private GradientDrawable panel(int color) {
        GradientDrawable d = new GradientDrawable();
        d.setCornerRadius(dp(18));
        d.setColor(color);
        return d;
    }
    private TextView label(String value, int size) {
        TextView tv = new TextView(this);
        tv.setText(value);
        tv.setTextSize(size);
        tv.setTextColor(INK);
        return tv;
    }
    private void add(LinearLayout root, View v) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(9);
        root.addView(v, p);
    }
    private Button button(LinearLayout root, String label, int color, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextColor(INK);
        button.setTextSize(15);
        button.setMinHeight(dp(48));
        button.setPadding(dp(12), dp(8), dp(12), dp(8));
        button.setBackground(panel(color));
        button.setOnClickListener(v -> action.run());
        add(root, button);
        return button;
    }
}
