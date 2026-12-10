package com.deera.accounting;

import android.app.Activity;\nimport android.content.Context;\nimport android.print.PrintManager;\nimport android.print.PrintDocumentAdapter;\nimport android.print.PrintAttributes;
import android.os.Bundle;
import android.os.Build;
import android.content.Intent;
import android.content.ContentValues;
import android.net.Uri;
import android.provider.MediaStore;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.webkit.WebChromeClient;
import android.webkit.ValueCallback;
import android.webkit.JavascriptInterface;
import android.widget.Toast;
import android.util.Base64;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.io.OutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

public class MainActivity extends Activity {
    private WebView webView;
    private ValueCallback<Uri[]> uploadCallback;
    private static final int FILE_CHOOSER_REQUEST = 4102;

    private static final String SECRET_ALIAS = "deera_api_secret_v1";
    private SecretKey getSecretKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(SECRET_ALIAS)) return (SecretKey) store.getKey(SECRET_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(SECRET_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void printThermal(String widthMm) {
            runOnUiThread(() -> {
                try {
                    int width = "58".equals(widthMm) ? 58000 : 80000;
                    PrintManager manager = (PrintManager) getSystemService(Context.PRINT_SERVICE);
                    PrintDocumentAdapter adapter = webView.createPrintDocumentAdapter("Deera-Receipt");
                    PrintAttributes.MediaSize media = new PrintAttributes.MediaSize("DEERA_ROLL_" + widthMm, "Thermal " + widthMm + " mm", width, 200000);
                    PrintAttributes attributes = new PrintAttributes.Builder().setMediaSize(media)
                            .setResolution(new PrintAttributes.Resolution("deera_thermal", "Thermal", 203, 203))
                            .setMinMargins(PrintAttributes.Margins.NO_MARGINS).build();
                    manager.print("Deera receipt", adapter, attributes);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "تعذر فتح خدمة الطباعة: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public boolean saveSecret(String key, String value) {
            if (!"api_token".equals(key) || value == null || value.length() > 2048) return false;
            try {
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.ENCRYPT_MODE, getSecretKey());
                byte[] encrypted = cipher.doFinal(value.getBytes("UTF-8"));
                byte[] iv = cipher.getIV();
                byte[] payload = new byte[iv.length + encrypted.length];
                System.arraycopy(iv, 0, payload, 0, iv.length);
                System.arraycopy(encrypted, 0, payload, iv.length, encrypted.length);
                getSharedPreferences("deera_secure", MODE_PRIVATE).edit()
                        .putString(key, Base64.encodeToString(payload, Base64.NO_WRAP)).apply();
                return true;
            } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public String getSecret(String key) {
            if (!"api_token".equals(key)) return "";
            try {
                String stored = getSharedPreferences("deera_secure", MODE_PRIVATE).getString(key, "");
                if (stored.isEmpty()) return "";
                byte[] payload = Base64.decode(stored, Base64.DEFAULT);
                if (payload.length <= 12) return "";
                byte[] iv = new byte[12], encrypted = new byte[payload.length - 12];
                System.arraycopy(payload, 0, iv, 0, 12);
                System.arraycopy(payload, 12, encrypted, 0, encrypted.length);
                Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
                cipher.init(Cipher.DECRYPT_MODE, getSecretKey(), new GCMParameterSpec(128, iv));
                return new String(cipher.doFinal(encrypted), "UTF-8");
            } catch (Exception e) { return ""; }
        }

        @JavascriptInterface
        public void savePng(String dataUrl, String fileName) {
            try {
                String encoded = dataUrl.substring(dataUrl.indexOf(",") + 1);
                byte[] bytes = Base64.decode(encoded, Base64.DEFAULT);
                OutputStream out;
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Images.Media.DISPLAY_NAME, fileName);
                    values.put(MediaStore.Images.Media.MIME_TYPE, "image/png");
                    values.put(MediaStore.Images.Media.RELATIVE_PATH, "Pictures/Deera");
                    values.put(MediaStore.Images.Media.IS_PENDING, 1);
                    Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) throw new IOException("Could not create image");
                    out = getContentResolver().openOutputStream(uri);
                    if (out == null) throw new IOException("Could not open image");
                    out.write(bytes); out.close();
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.Images.Media.IS_PENDING, 0);
                    getContentResolver().update(uri, done, null, null);
                } else {
                    File dir = new File(getExternalFilesDir(null), "Pictures/Deera");
                    if (!dir.exists()) dir.mkdirs();
                    out = new FileOutputStream(new File(dir, fileName));
                    out.write(bytes); out.close();
                }
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "تم حفظ صورة الفاتورة في مجلد الصور / Deera", Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "تعذر حفظ الصورة", Toast.LENGTH_LONG).show());
            }
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(android.graphics.Color.rgb(13, 59, 48));
        getWindow().setNavigationBarColor(android.graphics.Color.rgb(13, 59, 48));
        webView = new WebView(this);
        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setDatabaseEnabled(true);
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (uploadCallback != null) uploadCallback.onReceiveValue(null);
                uploadCallback = callback;
                Intent intent = params.createIntent();
                try { startActivityForResult(intent, FILE_CHOOSER_REQUEST); }
                catch (Exception e) { uploadCallback = null; return false; }
                return true;
            }
        });
        setContentView(webView);
        webView.loadUrl("file:///android_asset/index.html");
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && uploadCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            uploadCallback.onReceiveValue(results);
            uploadCallback = null;
        }
    }

    @Override public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack(); else super.onBackPressed();
    }
}