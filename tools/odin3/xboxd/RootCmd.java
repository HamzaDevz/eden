import android.os.IBinder;
import android.os.Parcel;

/// Runs a shell command as root through AYN's pservice, the way Odin settings does, and prints what
/// it returns. Only works from adb shell: app_process aborts in an app's sandbox.
public class RootCmd {
    public static void main(String[] args) throws Exception {
        IBinder binder = (IBinder) Class.forName("android.os.ServiceManager")
                .getMethod("getService", String.class).invoke(null, "PServerBinder");
        if (binder == null) {
            System.err.println("No PServerBinder");
            System.exit(2);
        }
        Parcel data = Parcel.obtain();
        Parcel reply = Parcel.obtain();
        data.writeStringArray(new String[] {String.join(" ", args), "1"});
        binder.transact(0, data, reply, 0);
        byte[] out = reply.createByteArray();
        if (out != null) {
            System.out.print(new String(out));
        }
    }
}
