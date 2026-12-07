package us.notjustme.app;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import us.notjustme.keys.NjmKeysPlugin;
import us.notjustme.nearby.NjmNearbyPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // The app's own plugins (spec/native.md §2, spec/anchors.md §2), registered before the bridge starts.
        registerPlugin(NjmKeysPlugin.class);
        registerPlugin(NjmNearbyPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
