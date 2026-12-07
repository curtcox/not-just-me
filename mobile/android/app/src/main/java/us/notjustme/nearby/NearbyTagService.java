package us.notjustme.nearby;

import android.nfc.cardemulation.HostApduService;
import android.os.Bundle;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * The anchor as an NFC tag (STATUS M1, spec/anchors.md §2): an NFC Forum Type 4 Tag, emulated with
 * host card emulation, whose NDEF message is one URI record, the anchor's current nearby link. Any
 * phone that taps it opens the link, as it would from a sticker. While the anchor serves nothing, the
 * tag has no NDEF file.
 */
public class NearbyTagService extends HostApduService {
    /** The link served, set by NjmNearbyPlugin; null when the anchor serves nothing. */
    static volatile String link = null;

    private static final byte[] NDEF_APP = {(byte) 0xD2, 0x76, 0x00, 0x00, (byte) 0x85, 0x01, 0x01};
    private static final byte[] CC_FILE = {(byte) 0xE1, 0x03};
    private static final byte[] NDEF_FILE = {(byte) 0xE1, 0x04};
    private static final byte[] OK = {(byte) 0x90, 0x00};
    private static final byte[] NOT_FOUND = {0x6A, (byte) 0x82};
    private static final byte[] WRONG = {0x6D, 0x00};
    /** Capability container: version 2.0, reads of up to 255 bytes, and a read-only NDEF file E104. */
    private static final byte[] CC = {0x00, 0x0F, 0x20, 0x00, (byte) 0xFF, 0x00, (byte) 0xFF, 0x04, 0x06, (byte) 0xE1, 0x04, 0x04, 0x00, 0x00, (byte) 0xFF};

    private byte[] selected = null;
    private byte[] ndef = null;

    @Override
    public byte[] processCommandApdu(byte[] apdu, Bundle extras) {
        if (apdu.length < 4) return WRONG;
        int ins = apdu[1] & 0xFF;
        if (ins == 0xA4) return select(apdu);
        if (ins == 0xB0) return read(apdu);
        return WRONG;
    }

    private byte[] select(byte[] apdu) {
        if (apdu.length < 5) return WRONG;
        int length = apdu[4] & 0xFF;
        if (apdu.length < 5 + length) return WRONG;
        byte[] id = Arrays.copyOfRange(apdu, 5, 5 + length);
        if ((apdu[2] & 0xFF) == 0x04 && Arrays.equals(id, NDEF_APP)) {
            selected = null;
            String current = link;
            ndef = current == null ? null : message(current);
            return OK;
        }
        if (Arrays.equals(id, CC_FILE)) {
            selected = CC;
            return OK;
        }
        if (Arrays.equals(id, NDEF_FILE) && ndef != null) {
            selected = ndef;
            return OK;
        }
        return NOT_FOUND;
    }

    private byte[] read(byte[] apdu) {
        if (selected == null) return NOT_FOUND;
        int offset = ((apdu[2] & 0xFF) << 8) | (apdu[3] & 0xFF);
        int want = apdu.length > 4 ? apdu[4] & 0xFF : 0;
        if (want == 0) want = 256;
        if (offset > selected.length) return new byte[] {0x6B, 0x00};
        int n = Math.min(want, selected.length - offset);
        byte[] out = new byte[n + 2];
        System.arraycopy(selected, offset, out, 0, n);
        out[n] = (byte) 0x90;
        out[n + 1] = 0x00;
        return out;
    }

    /** The NDEF file: its length, then one URI record (short if it fits in 255 bytes). */
    static byte[] message(String url) {
        byte prefix = 0x00;
        String rest = url;
        if (url.startsWith("https://")) {
            prefix = 0x04;
            rest = url.substring(8);
        }
        byte[] uri = rest.getBytes(StandardCharsets.UTF_8);
        if (uri.length > 900) return null;
        int payload = 1 + uri.length;
        boolean shortRecord = payload <= 255;
        int head = shortRecord ? 3 : 6;
        byte[] record = new byte[head + 1 + payload];
        record[0] = (byte) (shortRecord ? 0xD1 : 0xC1); // MB, ME, (SR), well-known type
        record[1] = 0x01;
        if (shortRecord) {
            record[2] = (byte) payload;
        } else {
            record[2] = 0;
            record[3] = 0;
            record[4] = (byte) (payload >> 8);
            record[5] = (byte) payload;
        }
        record[head] = 'U';
        record[head + 1] = prefix;
        System.arraycopy(uri, 0, record, head + 2, uri.length);
        byte[] file = new byte[2 + record.length];
        file[0] = (byte) (record.length >> 8);
        file[1] = (byte) record.length;
        System.arraycopy(record, 0, file, 2, record.length);
        return file;
    }

    @Override
    public void onDeactivated(int reason) {
        selected = null;
    }
}
