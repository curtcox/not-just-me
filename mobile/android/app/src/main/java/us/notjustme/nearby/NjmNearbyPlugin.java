package us.notjustme.nearby;

import android.Manifest;
import android.annotation.SuppressLint;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.UUID;

/**
 * Anchors nearby (STATUS M1, spec/anchors.md §2). An anchor serves its nearby link as a Bluetooth LE
 * characteristic and as an emulated NFC tag (NearbyTagService); a phone reads the characteristic.
 * The link only carries codes the anchor shows on screen anyway. Needs Android 12, as the hardware
 * keys do, so the Bluetooth permissions are the runtime ones that never imply location.
 */
@SuppressLint("MissingPermission")
@CapacitorPlugin(name = "NjmNearby", permissions = {
    @Permission(alias = "bluetooth", strings = {Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT, Manifest.permission.BLUETOOTH_ADVERTISE})
})
public class NjmNearbyPlugin extends Plugin {
    static final UUID SERVICE = UUID.fromString("b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750001");
    static final UUID LINK = UUID.fromString("b3f1c0de-6e6a-4d6d-9a5b-6e6a6d750002");
    private static final int MAX_LINK = 512;

    private volatile byte[] bleLink = null;
    private BluetoothGattServer server = null;
    private BluetoothLeAdvertiser advertiser = null;
    private final Handler main = new Handler(Looper.getMainLooper());

    private BluetoothAdapter adapter() {
        BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return manager == null ? null : manager.getAdapter();
    }

    private boolean hasNfcTag() {
        return getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION);
    }

    @PluginMethod
    public void status(PluginCall call) {
        boolean modern = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S;
        BluetoothAdapter adapter = adapter();
        boolean ble = modern && adapter != null && getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE);
        JSObject result = new JSObject();
        result.put("serve", modern && (hasNfcTag() || (ble && adapter.isMultipleAdvertisementSupported())));
        result.put("nfc", modern && hasNfcTag());
        result.put("read", ble);
        call.resolve(result);
    }

    /** Serves `{nfc, ble}` links, replacing any served before. */
    @PluginMethod
    public void serve(PluginCall call) {
        String nfc = call.getString("nfc");
        String ble = call.getString("ble");
        if (!valid(nfc) || !valid(ble)) {
            call.reject("nfc and ble must be https links of at most 512 bytes");
            return;
        }
        NearbyTagService.link = nfc;
        bleLink = ble.getBytes(StandardCharsets.UTF_8);
        if (server != null) {
            call.resolve();
            return;
        }
        if (getPermissionState("bluetooth") != PermissionState.GRANTED) {
            requestPermissionForAlias("bluetooth", call, "servePermitted");
            return;
        }
        startServing(call);
    }

    @PermissionCallback
    private void servePermitted(PluginCall call) {
        // Without Bluetooth the NFC tag still works.
        if (getPermissionState("bluetooth") == PermissionState.GRANTED) startServing(call);
        else call.resolve();
    }

    private void startServing(PluginCall call) {
        BluetoothAdapter adapter = adapter();
        if (adapter == null || !adapter.isEnabled() || !adapter.isMultipleAdvertisementSupported()) {
            call.resolve();
            return;
        }
        BluetoothManager manager = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        server = manager.openGattServer(getContext(), new BluetoothGattServerCallback() {
            @Override
            public void onCharacteristicReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattCharacteristic characteristic) {
                byte[] value = bleLink;
                if (value == null || !LINK.equals(characteristic.getUuid()) || offset > value.length) {
                    server.sendResponse(device, requestId, BluetoothGatt.GATT_FAILURE, offset, null);
                    return;
                }
                server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, Arrays.copyOfRange(value, offset, value.length));
            }
        });
        BluetoothGattService service = new BluetoothGattService(SERVICE, BluetoothGattService.SERVICE_TYPE_PRIMARY);
        service.addCharacteristic(new BluetoothGattCharacteristic(LINK, BluetoothGattCharacteristic.PROPERTY_READ, BluetoothGattCharacteristic.PERMISSION_READ));
        server.addService(service);
        advertiser = adapter.getBluetoothLeAdvertiser();
        advertiser.startAdvertising(
            new AdvertiseSettings.Builder().setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_LOW_LATENCY).setConnectable(true).setTimeout(0).build(),
            new AdvertiseData.Builder().addServiceUuid(new ParcelUuid(SERVICE)).setIncludeDeviceName(false).build(),
            advertising);
        call.resolve();
    }

    private final AdvertiseCallback advertising = new AdvertiseCallback() {};

    @PluginMethod
    public void stop(PluginCall call) {
        stopServing();
        call.resolve();
    }

    private void stopServing() {
        NearbyTagService.link = null;
        bleLink = null;
        if (advertiser != null) advertiser.stopAdvertising(advertising);
        if (server != null) server.close();
        advertiser = null;
        server = null;
    }

    @Override
    protected void handleOnDestroy() {
        stopServing();
    }

    /** Finds the nearest anchor by Bluetooth and reads its link. */
    @PluginMethod
    public void read(PluginCall call) {
        if (getPermissionState("bluetooth") != PermissionState.GRANTED) {
            requestPermissionForAlias("bluetooth", call, "readPermitted");
            return;
        }
        startReading(call);
    }

    @PermissionCallback
    private void readPermitted(PluginCall call) {
        if (getPermissionState("bluetooth") == PermissionState.GRANTED) startReading(call);
        else call.reject("Bluetooth is not allowed for this app");
    }

    private void startReading(PluginCall call) {
        BluetoothAdapter adapter = adapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("Turn on Bluetooth to find the anchor");
            return;
        }
        int timeout = Math.min(Math.max(call.getInt("timeout", 20000), 1000), 60000);
        final boolean[] done = {false};
        final BluetoothGatt[] gatt = {null};
        ScanCallback scan = new ScanCallback() {
            @Override
            public void onScanResult(int type, ScanResult result) {
                synchronized (done) {
                    if (done[0] || gatt[0] != null) return;
                    adapter.getBluetoothLeScanner().stopScan(this);
                    gatt[0] = result.getDevice().connectGatt(getContext(), false, new BluetoothGattCallback() {
                        @Override
                        public void onConnectionStateChange(BluetoothGatt g, int status, int state) {
                            if (state == BluetoothProfile.STATE_CONNECTED) g.discoverServices();
                            else if (state == BluetoothProfile.STATE_DISCONNECTED) finish(call, done, g, null, "The anchor went away");
                        }

                        @Override
                        public void onServicesDiscovered(BluetoothGatt g, int status) {
                            BluetoothGattService s = g.getService(SERVICE);
                            BluetoothGattCharacteristic c = s == null ? null : s.getCharacteristic(LINK);
                            if (c == null || !g.readCharacteristic(c)) finish(call, done, g, null, "That device is not an anchor");
                        }

                        /** Android 12: the value comes on the characteristic. */
                        @Override
                        @SuppressWarnings("deprecation")
                        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
                            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) onCharacteristicRead(g, c, c.getValue(), status);
                        }

                        @Override
                        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
                            if (status == BluetoothGatt.GATT_SUCCESS) finish(call, done, g, new String(value, StandardCharsets.UTF_8), null);
                            else finish(call, done, g, null, "The anchor did not answer");
                        }
                    }, BluetoothDevice.TRANSPORT_LE);
                }
            }
        };
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SERVICE)).build();
        adapter.getBluetoothLeScanner().startScan(Collections.singletonList(filter), new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), scan);
        main.postDelayed(() -> {
            synchronized (done) {
                if (gatt[0] == null && !done[0]) adapter.getBluetoothLeScanner().stopScan(scan);
            }
            finish(call, done, gatt[0], null, "No anchor found nearby");
        }, timeout);
    }

    private void finish(PluginCall call, boolean[] done, BluetoothGatt gatt, String link, String error) {
        synchronized (done) {
            if (done[0]) return;
            done[0] = true;
        }
        if (gatt != null) gatt.close();
        if (link != null) {
            JSObject result = new JSObject();
            result.put("link", link);
            call.resolve(result);
        } else {
            call.reject(error);
        }
    }

    private static boolean valid(String link) {
        return link != null && (link.startsWith("https://") || link.startsWith("http://localhost")) && link.getBytes(StandardCharsets.UTF_8).length <= MAX_LINK;
    }
}
