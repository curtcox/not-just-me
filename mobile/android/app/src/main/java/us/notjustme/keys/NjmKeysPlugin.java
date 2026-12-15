package us.notjustme.keys;

import android.content.pm.PackageManager;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.util.Base64;
import android.security.keystore.KeyProperties;

import androidx.annotation.RequiresApi;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.math.BigInteger;
import java.security.KeyFactory;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.ProviderException;
import java.security.PublicKey;
import java.security.cert.Certificate;
import java.security.interfaces.ECPublicKey;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.ECPoint;
import java.security.spec.ECPublicKeySpec;
import java.util.regex.Pattern;

import javax.crypto.KeyAgreement;

/**
 * Leaf keys in StrongBox, or the TEE where there is none (task M1, spec/native.md §2). A key is a
 * P-256 key-agreement key in the Android Keystore, usable for 30 seconds after the person's strong
 * biometrics or device credential, invalidated if biometrics are re-enrolled, and never exported.
 * The app gets its public key and the Diffie-Hellman step, never the private key.
 */
@CapacitorPlugin(name = "NjmKeys")
public class NjmKeysPlugin extends Plugin {
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final Pattern ALIAS = Pattern.compile("^njm-leaf-[0-9a-f]{24}$");
    private static final int AUTH_SECONDS = 30;
    private static final int AUTHENTICATORS = BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL;

    private boolean hasStrongBox() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && getContext().getPackageManager().hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE);
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        // Key agreement in the Keystore needs Android 12.
        result.put("available", Build.VERSION.SDK_INT >= Build.VERSION_CODES.S);
        result.put("hardware", hasStrongBox() ? "strongbox" : "tee");
        call.resolve(result);
    }

    @PluginMethod
    public void create(PluginCall call) {
        String alias = validAlias(call);
        if (alias == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.reject("Secure keys need Android 12 or later");
            return;
        }
        String challengeHex = call.getString("challenge", "");
        if (!challengeHex.matches("^[0-9a-f]{64}$")) {
            call.reject("challenge must be 32 bytes in hex");
            return;
        }
        byte[] challenge = unhex(challengeHex);
        try {
            String hardware = "strongbox";
            PublicKey publicKey;
            try {
                publicKey = generate(alias, hasStrongBox(), challenge);
                if (!hasStrongBox()) hardware = "tee";
            } catch (ProviderException e) {
                // No StrongBox (StrongBoxUnavailableException), or one older than key agreement, which
                // fails in its own way. A failure that is not StrongBox's happens again below.
                publicKey = generate(alias, false, challenge);
                hardware = "tee";
            }
            JSObject result = new JSObject();
            result.put("publicKey", hex(uncompressed((ECPublicKey) publicKey)));
            result.put("hardware", hardware);
            result.put("attestation", attestation(alias));
            call.resolve(result);
        } catch (Exception e) {
            call.reject("Could not make the key: " + e.getMessage());
        }
    }

    @RequiresApi(api = Build.VERSION_CODES.S)
    private PublicKey generate(String alias, boolean strongBox, byte[] challenge) throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, KEYSTORE);
        generator.initialize(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_AGREE_KEY)
                .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(AUTH_SECONDS, KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL)
                .setInvalidatedByBiometricEnrollment(true)
                .setIsStrongBoxBacked(strongBox)
                // Key attestation (spec/native.md §2): the certificate chain carries this challenge.
                .setAttestationChallenge(challenge)
                .build());
        return generator.generateKeyPair().getPublic();
    }

    /** The key's attestation certificate chain, the key's own first, each DER in base64. */
    private JSObject attestation(String alias) {
        JSObject out = new JSObject();
        JSArray chain = new JSArray();
        try {
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            Certificate[] certs = store.getCertificateChain(alias);
            if (certs != null) for (Certificate cert : certs) chain.put(Base64.encodeToString(cert.getEncoded(), Base64.NO_WRAP));
        } catch (Exception e) {
            // No chain: the vault records the key as the app's claim.
        }
        out.put("chain", chain);
        return out;
    }

    /** One prompt, then the Diffie-Hellman step for each peer: the x-coordinate of the shared point. */
    @PluginMethod
    public void agree(PluginCall call) {
        String alias = validAlias(call);
        if (alias == null) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            call.reject("Secure keys need Android 12 or later");
            return;
        }
        JSArray peers = call.getArray("peers");
        if (peers == null || peers.length() == 0 || peers.length() > 64) {
            call.reject("peers must be a list of public keys");
            return;
        }
        String reason = call.getString("reason", "Unlock your share");
        getActivity().runOnUiThread(() -> {
            BiometricPrompt prompt = new BiometricPrompt(getActivity(), ContextCompat.getMainExecutor(getContext()), new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    try {
                        call.resolve(agreeAll(alias, peers));
                    } catch (Exception e) {
                        call.reject("The key did not unlock: " + e.getMessage());
                    }
                }

                @Override
                public void onAuthenticationError(int code, CharSequence message) {
                    call.reject(message.toString());
                }
            });
            prompt.authenticate(new BiometricPrompt.PromptInfo.Builder().setTitle("Not Just Me").setSubtitle(reason).setAllowedAuthenticators(AUTHENTICATORS).build());
        });
    }

    @RequiresApi(api = Build.VERSION_CODES.S)
    private JSObject agreeAll(String alias, JSArray peers) throws Exception {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        PrivateKey key = (PrivateKey) store.getKey(alias, null);
        if (key == null) throw new IllegalStateException("That key is not on this device");
        ECPublicKey own = (ECPublicKey) store.getCertificate(alias).getPublicKey();
        JSArray secrets = new JSArray();
        for (int i = 0; i < peers.length(); i++) {
            byte[] point = unhex(peers.getString(i));
            if (point == null || point.length != 65 || point[0] != 4) throw new IllegalArgumentException("A peer is not an uncompressed P-256 point");
            ECPoint w = new ECPoint(new BigInteger(1, java.util.Arrays.copyOfRange(point, 1, 33)), new BigInteger(1, java.util.Arrays.copyOfRange(point, 33, 65)));
            PublicKey peer = KeyFactory.getInstance("EC").generatePublic(new ECPublicKeySpec(w, own.getParams()));
            KeyAgreement agreement = KeyAgreement.getInstance("ECDH", KEYSTORE);
            agreement.init(key);
            agreement.doPhase(peer, true);
            secrets.put(hex(agreement.generateSecret()));
        }
        JSObject result = new JSObject();
        result.put("secrets", secrets);
        return result;
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String alias = validAlias(call);
        if (alias == null) return;
        try {
            KeyStore store = KeyStore.getInstance(KEYSTORE);
            store.load(null);
            store.deleteEntry(alias);
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not remove the key: " + e.getMessage());
        }
    }

    private String validAlias(PluginCall call) {
        String alias = call.getString("alias");
        if (alias == null || !ALIAS.matcher(alias).matches()) {
            call.reject("alias must look like njm-leaf-<24 hex digits>");
            return null;
        }
        return alias;
    }

    /** 0x04, then x and y, each 32 bytes. */
    static byte[] uncompressed(ECPublicKey key) {
        byte[] out = new byte[65];
        out[0] = 4;
        place(key.getW().getAffineX(), out, 1);
        place(key.getW().getAffineY(), out, 33);
        return out;
    }

    private static void place(BigInteger value, byte[] out, int at) {
        byte[] bytes = value.toByteArray();
        int skip = bytes.length > 32 ? bytes.length - 32 : 0;
        System.arraycopy(bytes, skip, out, at + 32 - (bytes.length - skip), bytes.length - skip);
    }

    static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) out.append(String.format("%02x", b));
        return out.toString();
    }

    static byte[] unhex(String text) {
        if (text == null || text.length() % 2 != 0) return null;
        byte[] out = new byte[text.length() / 2];
        for (int i = 0; i < out.length; i++) {
            int hi = Character.digit(text.charAt(2 * i), 16);
            int lo = Character.digit(text.charAt(2 * i + 1), 16);
            if (hi < 0 || lo < 0) return null;
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }
}
