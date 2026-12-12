package fr.odin3.update;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

// Progress window of update.sh, which runs as root at boot, starts this activity over ES-DE and sends it
// its state by broadcast (title, step, pct, log, end): the app itself installs nothing.
public class Main extends Activity {
    static final String STATUS = "fr.odin3.update.STATUS";
    final Handler handler = new Handler(Looper.getMainLooper());
    final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context c, Intent i) {
            show(i);
        }
    };
    TextView title, step, log;
    ProgressBar bar;
    float dp;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        dp = getResources().getDisplayMetrics().density;
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        int pad = px(32);
        card.setPadding(pad, pad, pad, pad);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xFF1E2329);
        bg.setCornerRadius(px(20));
        card.setBackground(bg);
        title = text(card, 26, 0xFFFFFFFF, "Mise à jour de la console");
        step = text(card, 20, 0xFFDDE3EA, "Préparation…");
        bar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setIndeterminate(true);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, px(12));
        lp.topMargin = lp.bottomMargin = px(16);
        card.addView(bar, lp);
        log = text(card, 16, 0xFFAAB4BE, "");
        text(card, 14, 0xFF7F8A96, "Jeux, sauvegardes et réglages sont conservés. Ne pas éteindre la console.");
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFF101418);
        int width = (int) Math.min(getResources().getDisplayMetrics().widthPixels * 0.7, px(900));
        root.addView(card, new FrameLayout.LayoutParams(width, -2, Gravity.CENTER));
        setContentView(root);
        registerReceiver(receiver, new IntentFilter(STATUS), RECEIVER_EXPORTED);
        show(getIntent());
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        show(i);
    }

    int px(int v) {
        return (int) (v * dp);
    }

    TextView text(LinearLayout parent, int sp, int color, String s) {
        TextView t = new TextView(this);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setText(s);
        t.setPadding(0, px(4), 0, px(4));
        parent.addView(t);
        return t;
    }

    void show(Intent i) {
        if (i == null || !i.hasExtra("step"))
            return;
        String t = i.getStringExtra("title");
        if (t != null && !t.isEmpty())
            title.setText(t);
        step.setText(i.getStringExtra("step"));
        int pct = i.getIntExtra("pct", -1);
        bar.setIndeterminate(pct < 0);
        if (pct >= 0)
            bar.setProgress(pct);
        String l = i.getStringExtra("log");
        log.setText(l == null ? "" : l);
        boolean end = i.getBooleanExtra("end", false);
        handler.removeCallbacksAndMessages(null);
        bar.setVisibility(end ? View.GONE : View.VISIBLE);
        if (end)
            handler.postDelayed(this::finish, 6000);
    }

    // B on a pad: back to ES-DE, update.sh brings the window back before its next install
    @Override
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(receiver);
        super.onDestroy();
    }
}
