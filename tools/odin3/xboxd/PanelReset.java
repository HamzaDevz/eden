// SPDX-FileCopyrightText: Copyright 2027 Eden Emulator Project
// SPDX-License-Identifier: GPL-3.0-or-later

// Turns every screen off and on again in SurfaceFlinger, for boot.sh: when the TV comes back before
// the console's own screen, it goes on pacing the apps with a synthetic vsync until all of them have
// been off and the console's own one is on first, as it is here. A display id limits it to that screen.

import android.os.IBinder;
import java.lang.reflect.Method;

public final class PanelReset {
    public static void main(String[] args) throws Exception {
        final ClassLoader loader = (ClassLoader) Class.forName("com.android.internal.os.ClassLoaderFactory")
                .getDeclaredMethod("createClassLoader", String.class, String.class, String.class,
                        ClassLoader.class, int.class, boolean.class, String.class)
                .invoke(null, "/system/framework/services.jar", null, null,
                        ClassLoader.getSystemClassLoader(), 0, true, null);
        final Class<?> control = loader.loadClass("com.android.server.display.DisplayControl");
        final Method load = Runtime.class.getDeclaredMethod("loadLibrary0", Class.class, String.class);
        load.setAccessible(true);
        load.invoke(Runtime.getRuntime(), control, "android_servers");
        final Method power = Class.forName("android.view.SurfaceControl")
                .getMethod("setDisplayPowerMode", IBinder.class, int.class);
        final Method token = control.getMethod("getPhysicalDisplayToken", long.class);
        final long[] ids = args.length > 0 ? new long[] {Long.parseLong(args[0])}
                : (long[]) control.getMethod("getPhysicalDisplayIds").invoke(null);
        try {
            for (long id : ids) {
                power.invoke(null, token.invoke(null, id), 0);
            }
            Thread.sleep(200);
        } finally {
            for (long id : ids) {
                power.invoke(null, token.invoke(null, id), 2);
            }
        }
        // A regular exit crashes in the library's own cleanup
        Runtime.getRuntime().halt(0);
    }
}
