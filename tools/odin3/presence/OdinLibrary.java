import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.util.Xml;
import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.*;
import java.nio.file.*;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.*;

// One low-priority pass, independent of the presence loop. Never opens a ROM or reports a session.
public final class OdinLibrary {
    private static final String[] COVER = {"covers", "3dboxes"};
    private static final String[] SCENE = {"fanart", "screenshots", "titlescreens", "miximages"};
    private static final Pattern ID = Pattern.compile("(?i)(?<![0-9a-f])01[0-9a-f]{14}(?![0-9a-f])");
    private static final Pattern LINK = Pattern.compile("href=\"([^/\"?#]+\\.png)\"", Pattern.CASE_INSENSITIVE);
    private static final String EXT = "7z zip gb gbc gba ngp ngc n64 z64 v64 iso cso pbp chd cue gdi cdi rvz wbfs wad gcm gcz nds 3ds cci cia nsp xci wua psvita sfc smc nes md gen sms gg pce";
    private static final Map<String,String> SYSTEMS = new LinkedHashMap<>();
    static {
        for (String line : new String[]{
                "gb Game Boy", "gbc Game Boy Color", "gba Game Boy Advance", "n64 Nintendo 64",
                "gc GameCube", "nds Nintendo DS", "n3ds Nintendo 3DS", "wii Wii", "wiiu Wii U",
                "nes Nintendo Entertainment System", "snes Super Nintendo Entertainment System"}) {
            int sp = line.indexOf(' ');
            SYSTEMS.put(line.substring(0, sp), "Nintendo - " + line.substring(sp + 1));
        }
        SYSTEMS.put("psx", "Sony - PlayStation");
        for (int i = 2; i <= 4; i++) SYSTEMS.put("ps" + i, "Sony - PlayStation " + i);
        SYSTEMS.put("psp", "Sony - PlayStation Portable");
        SYSTEMS.put("psvita", "Sony - PlayStation Vita");
        SYSTEMS.put("xbox", "Microsoft - Xbox");
        SYSTEMS.put("xbox360", "Microsoft - Xbox 360");
        SYSTEMS.put("ngpc", "SNK - Neo Geo Pocket Color");
        SYSTEMS.put("dreamcast", "Sega - Dreamcast");
        SYSTEMS.put("saturn", "Sega - Saturn");
        SYSTEMS.put("megadrive", "Sega - Mega Drive - Genesis");
        SYSTEMS.put("genesis", SYSTEMS.get("megadrive"));
        SYSTEMS.put("gamegear", "Sega - Game Gear");
        SYSTEMS.put("mastersystem", "Sega - Master System - Mark III");
        SYSTEMS.put("pce", "NEC - PC Engine - TurboGrafx 16");
        for (String s : new String[]{"switch", "windows", "mugen"}) SYSTEMS.put(s, null);
    }

    private final File roms, es, cache;
    private final Map<String,String> retries = new HashMap<>();
    private final List<String> rows = new ArrayList<>(), pending = new ArrayList<>();
    private int saved, requests;
    private final long now = System.currentTimeMillis();

    OdinLibrary(File base) {
        roms = new File(base, "Emulations/ROMs");
        es = new File(base, "ES-DE");
        cache = new File(es, "quijoue");
    }

    static String key(String s) {
        return Normalizer.normalize(s, Normalizer.Form.NFD).toLowerCase(Locale.ROOT)
                .replaceAll("[^\\p{L}\\p{N}]", "");
    }

    static String clean(String s) {
        return s.replaceAll("(?i)\\.(xiso|trim)$", "").replaceAll("(?i)\\s*\\[(?:01[0-9a-f]{14}|v[0-9]+|USA|EU|EUR|Base)\\].*$", "")
                .replaceAll("(?i)\\s*\\((?:Europe|World|USA|Japan|France|EU|En,|Rev |Disc )[^)]*\\).*$", "")
                .replaceAll("(?i)\\s+v[0-9.]+$", "").replaceAll("[._]+", " ").trim();
    }

    static Map<String,String> names(File f) throws Exception {
        Map<String,String> names = new HashMap<>();
        if (!f.isFile()) return names;
        XmlPullParser xml = Xml.newPullParser();
        xml.setInput(new StringReader("<root>" + new String(Files.readAllBytes(f.toPath())).replaceFirst("^<\\?xml[^>]+>", "") + "</root>"));
        String path = null, name = null;
        boolean hidden = false;
        for (int e = xml.next(); e != XmlPullParser.END_DOCUMENT; e = xml.next()) {
            if (e == XmlPullParser.START_TAG) {
                switch (xml.getName()) {
                    case "game": path = name = null; hidden = false; break;
                    case "path": path = xml.nextText().replaceFirst("^\\./", ""); break;
                    case "name": name = xml.nextText(); break;
                    case "hidden": hidden = "true".equals(xml.nextText()); break;
                }
            } else if (e == XmlPullParser.END_TAG && "game".equals(xml.getName()) && path != null) {
                if (hidden || name != null) names.put(path, hidden ? "" : name);
            }
        }
        return names;
    }

    private byte[] get(String url, int limit) throws IOException {
        if (++requests > 36) throw new IOException("request budget");
        Process p = new ProcessBuilder("/system/bin/curl", "-q", "-fs", "--max-time", "12",
                "--max-filesize", Integer.toString(limit), "--", url).start();
        try (InputStream in = p.getInputStream()) {
            byte[] data = in.readNBytes(limit + 1);
            if (data.length > limit) throw new IOException("download too large");
            int status = p.waitFor();
            if (status != 0) throw new IOException("curl exit " + status);
            return data;
        } catch (InterruptedException e) {
            throw new IOException(e);
        } finally { p.destroy(); }
    }

    private static void write(File target, byte[] bytes) throws IOException {
        target.getParentFile().mkdirs();
        Path tmp = Files.createTempFile(target.getParentFile().toPath(), ".qj-", ".tmp");
        try {
            Files.write(tmp, bytes);
            Files.move(tmp, target.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally { Files.deleteIfExists(tmp); }
    }

    private boolean store(File dest, byte[] bytes) throws IOException {
        BitmapFactory.Options opts = new BitmapFactory.Options();
        opts.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        if (opts.outWidth < 32 || opts.outHeight < 32 || (long)opts.outWidth * opts.outHeight > 50000000) return false;
        opts.inJustDecodeBounds = false; opts.inSampleSize = 1;
        while (Math.max(opts.outWidth, opts.outHeight) / opts.inSampleSize > 2400) opts.inSampleSize *= 2;
        Bitmap image = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, opts);
        if (image == null) return false;
        try {
            for (int quality : new int[]{91, 77, 60}) {
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                if (image.compress(Bitmap.CompressFormat.JPEG, quality, out) && out.size() < 1900000) {
                    write(dest, out.toByteArray());
                    saved++;
                    return true;
                }
            }
            return false;
        } finally { image.recycle(); }
    }

    private final Map<File, Set<String>> listings = new HashMap<>();

    private boolean local(String system, String stem, String[] kinds, File dest) throws IOException {
        File large = null;
        for (String kind : kinds) {
            for (File root : new File[]{new File(es, "downloaded_media"), cache}) {
                File base = new File(root, system + "/" + kind + "/" + stem);
                File parent = base.getParentFile();
                Set<String> files = listings.computeIfAbsent(parent, dir -> {
                    String[] entries = dir.list();
                    return entries == null ? Collections.emptySet() : new HashSet<>(Arrays.asList(entries));
                });
                for (String ext : new String[]{".jpg", ".png", ".jpeg", ".webp"}) {
                    if (!files.contains(base.getName() + ext)) continue;
                    File f = new File(base + ext);
                    long size = f.length();
                    if (size > 0 && size < 1900000) return true;
                    if (size >= 1900000 && size < 12000000 && large == null) large = f;
                }
            }
        }
        return dest.length() > 0 || (large != null && store(dest, Files.readAllBytes(large.toPath())));
    }

    private void download(File dest, String url) throws IOException {
        if (url != null && !url.isEmpty()) store(dest, get(url, 10000000));
    }

    private void nintendo(String title, String id, File cover, File scene) throws Exception {
        String q = id == null ? title.replaceAll("[^\\p{L}\\p{N}]+", " ") : "application_id_s:" + id;
        String url = "https://search.nintendo-europe.com/en/select?fq=type:GAME&wt=json&rows=10&q=" + Uri.encode(q)
                + "&fl=title,application_id_s,system_names_txt,image_url_sq_s,image_url_h2x1_s,image_url_h16x9_s";
        JSONArray docs = new JSONObject(new String(get(url, 200000))).getJSONObject("response").getJSONArray("docs");
        JSONObject hit = null;
        for (int i = 0; i < docs.length(); i++) {
            JSONObject d = docs.getJSONObject(i);
            if (id != null ? !id.equalsIgnoreCase(d.optString("application_id_s")) :
                    !key(title).equals(key(d.optString("title"))) || !d.optString("system_names_txt").contains("\"Nintendo Switch\"")) continue;
            if (hit != null) return;
            hit = d;
        }
        if (hit == null) return;
        for (File dest : new File[]{scene, cover}) {
            if (dest == null) continue;
            String img = hit.optString(dest == scene ? "image_url_h2x1_s" : "image_url_sq_s");
            if (dest == scene && img.isEmpty()) img = hit.optString("image_url_h16x9_s");
            if (!img.startsWith("https://www.nintendo.com/eu/media/images/")) continue;
            if (dest == scene && img.contains("_image500w.")) {
                try { download(dest, img.replace("_image500w.", "_image1600w.")); } catch (IOException ignored) {}
            }
            if (!dest.isFile()) download(dest, img);
        }
    }

    private void retro(String system, String title, File dest, String kind) throws Exception {
        String url = "https://thumbnails.libretro.com/" + Uri.encode(SYSTEMS.get(system)) + "/Named_" + kind + "/";
        File list = new File(cache, ".catalog/" + system + "-" + kind);
        if (!list.exists() || now - list.lastModified() > 7L * 86400000) {
            byte[] data = get(url, 12000000);
            if (!LINK.matcher(new String(data)).find()) return;
            write(list, data);
        }
        String wanted = key(title);
        Matcher links = LINK.matcher(new String(Files.readAllBytes(list.toPath())));
        String best = null;
        int rank = 0;
        while (links.find()) {
            String name = Uri.decode(links.group(1));
            if (name.contains("/") || name.contains("\\") || name.matches("(?i).*\\((Demo|Beta|Proto|Sample).*")) continue;
            String base = clean(name.substring(0, name.length() - 4)).replaceFirst("^(.*), (The|A|An)( - .*|$)", "$2 $1$3");
            if (!key(base).equals(wanted)) continue;
            int score = name.contains("(France") ? 4 : name.contains("(Europe") ? 3 : name.contains("(USA") ? 2 : 1;
            if (score > rank) { best = links.group(1); rank = score; }
        }
        if (best != null) {
            try { download(dest, url + best); } catch (IOException ignored) {}
            if (!dest.isFile()) {
                String repo = SYSTEMS.get(system).replace(' ', '_');
                download(dest, "https://raw.githubusercontent.com/libretro-thumbnails/" + repo + "/master/Named_" + kind + "/" + best);
            }
        }
    }

    // Only the ES-DE shortcut title, never its connection details.
    private void steam(String title, File cover, File scene) throws Exception {
        String url = "https://store.steampowered.com/api/storesearch/?cc=fr&l=french&term=" + Uri.encode(title);
        JSONArray games = new JSONObject(new String(get(url, 300000))).getJSONArray("items");
        int id = 0;
        for (int i = 0; i < games.length(); i++) {
            JSONObject item = games.getJSONObject(i);
            if (!"app".equals(item.optString("type")) || !key(title).equals(key(item.optString("name")))) continue;
            if (id != 0) return;
            id = item.getInt("id");
        }
        if (id <= 0) return;
        String root = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/" + id + "/";
        try {
            if (cover != null) download(cover, root + "library_600x900.jpg");
        } finally {
            if (scene != null) download(scene, root + "library_hero.jpg");
        }
    }

    private void game(String system, String rel, String label, File embedded) throws Exception {
        String stem = rel.substring(0, rel.lastIndexOf('.'));
        String filename = new File(stem).getName();
        if (label == null) label = filename;
        if (label.isEmpty() || (label + rel).matches("(?s).*[\\t\\r\\n].*")) return;
        Matcher match = ID.matcher(filename);
        String id = match.find() ? match.group().toLowerCase(Locale.ROOT) : null;
        if (system.equals("switch") && ((id != null && !id.endsWith("000")) ||
                filename.matches("(?i).*(\\bUPD\\b|\\bUpdate\\b|\\bDLC\\b).*"))) return;
        String chosen = stem;
        String[] alternatives = {stem, stem.endsWith(".xiso") ? stem.substring(0, stem.length()-5) : null,
                stem.contains("/") ? new File(stem).getParent() : null};
        File cover = null, scene = null;
        int score = -1;
        for (String candidate : alternatives) {
            if (candidate == null) continue;
            File c = new File(cache, system + "/covers/" + candidate + ".jpg");
            File s = new File(cache, system + "/fanart/" + candidate + ".jpg");
            // Include the other file extensions and screenshots already prepared by library.py.
            boolean hasC = local(system, candidate, COVER, c);
            boolean hasS = local(system, candidate, SCENE, s);
            int found = (hasC ? 1 : 0) + (hasS ? 1 : 0);
            if (found > score) {
                chosen = candidate;
                cover = hasC ? null : c;
                scene = hasS ? null : s;
                score = found;
            }
            if (found == 2) break;
        }
        rows.add(system + "\t" + label + "\t" + stem + "\t" + chosen + "\n");
        if (score == 2) return;
        String title = clean(label);
        if (title.isEmpty()) title = clean(filename);
        String token = system + "\t" + stem + "\t" + title;
        // Recheck old misses when the Nintendo catalogue gains another supported format.
        if (system.equals("switch")) token += "\t16x9";
        long retry = Long.parseLong(retries.getOrDefault(token, "0"));
        if (now >= retry && requests < 36) {
            retry = now + 86400000;
            try {
                if (embedded != null) {
                    for (File dest : new File[]{cover, scene}) {
                        if (dest == null) continue;
                        String file = dest == cover ? "icon0.png" : "pic1.png";
                        File src = new File(embedded, system.equals("ps3") ? file.toUpperCase(Locale.ROOT) : file);
                        if (src.isFile() && src.length() < 12000000) store(dest, Files.readAllBytes(src.toPath()));
                    }
                }
                if (system.equals("switch")) nintendo(title, id, cover, scene);
                else if (system.equals("windows")) steam(title, cover, scene);
                else if (SYSTEMS.get(system) != null) {
                    try {
                        if (scene != null && !scene.exists()) retro(system, title, scene, "Snaps");
                    } finally {
                        if (cover != null && !cover.exists()) retro(system, title, cover, "Boxarts");
                    }
                }
            } catch (Exception e) {
                retry = now + 900000;
                System.err.println(system + ": " + e.getClass().getSimpleName() + " " + e.getMessage());
            }
        }
        if ((cover != null && !cover.exists()) || (scene != null && !scene.exists()))
            pending.add(retry + "\t" + token + "\n");
    }

    private void scan(String system, File dir, String prefix, Map<String,String> labels, int depth) throws Exception {
        File[] files = dir.listFiles();
        if (files == null) throw new IOException("unreadable directory: " + system);
        Arrays.sort(files);
        for (File file : files) {
            String name = file.getName();
            if (name.startsWith(".") || name.contains("\t") || name.contains("\n") || Files.isSymbolicLink(file.toPath())) continue;
            String rel = prefix + name;
            if (file.isDirectory()) {
                if (system.equals("ps4") && !name.endsWith("-UPDATE") && new File(file, "eboot.bin").exists())
                    game(system, rel + ".ps4", null, new File(file, "sce_sys"));
                else if (system.equals("ps3") && new File(file, "PS3_GAME/USRDIR/EBOOT.BIN").exists()) {
                    game(system, rel + ".ps3", null, new File(file, "PS3_GAME"));
                } else if (system.equals("ps3") && new File(file, "PS3_GAME/PKGDIR/PARAM.SFO").isFile()) {
                    game(system, rel + ".ps3", null, new File(file, "PS3_GAME/PKGDIR"));
                } else if (depth < 5 && !Arrays.asList("ps4","windows","mugen","xbox360").contains(system))
                    scan(system, file, rel + "/", labels, depth + 1);
                continue;
            }
            int dot = name.lastIndexOf('.');
            if (dot <= 0 || name.equalsIgnoreCase("PARAM.pbp") || name.endsWith(".part") || file.length() == 0) continue;
            String ext = name.substring(dot+1).toLowerCase(Locale.ROOT);
            if (system.equals("ps3") && !Arrays.asList("iso","ps3","desktop").contains(ext)) continue;
            if (system.equals("switch") && !Arrays.asList("nsp","xci","nro","nca","nso").contains(ext)) continue;
            if (!((" " + EXT + " ").contains(" " + ext + " ") || labels.containsKey(rel) || (system.equals("switch") && Arrays.asList("nro","nca","nso").contains(ext))
                    || (system.equals("ps3") && ext.equals("ps3"))
                    || (system.equals("windows") && ext.equals("art"))
                    || ((system.equals("mugen") || system.equals("ps3")) && ext.equals("desktop"))
                    || (system.equals("xbox360") && ext.equals("xex")))) continue;
            game(system, rel, labels.get(rel), null);
        }
    }

    void run() throws Exception {
        if (!roms.isDirectory() || !es.isDirectory()) return;
        File retryFile = new File(cache, "pending.tsv");
        if (retryFile.isFile()) for (String line : Files.readAllLines(retryFile.toPath())) {
            int tab = line.indexOf('\t');
            if (tab > 0 && line.substring(0, tab).matches("[0-9]{1,14}"))
                retries.put(line.substring(tab+1), line.substring(0,tab));
        }
        for (String system : SYSTEMS.keySet()) {
            File dir = new File(roms, system.equals("wiiu") ? "wiiu/roms" : system);
            if (dir.isDirectory()) scan(system, dir, "", names(new File(es, "gamelists/" + system + "/gamelist.xml")), 0);
        }
        if (rows.isEmpty() || !roms.isDirectory()) return;
        update(new File(cache, "library.tsv"), rows);
        update(retryFile, pending);
        System.out.println(rows.size() + " entries, " + saved + " images saved, " + pending.size() + " pending");
    }

    static void update(File f, List<String> lines) throws IOException {
        byte[] bytes = String.join("", lines).getBytes();
        if (!f.isFile() || !Arrays.equals(Files.readAllBytes(f.toPath()), bytes)) write(f, bytes);
    }

    public static void main(String[] args) throws Exception {
        try {
            if (android.system.Os.getuid() == 0) {
                // The boot service lacks the adb shell’s supplementary inet group.
                android.system.Os.setgid(3003); // AID_INET, needed for DNS and HTTPS after dropping root
                android.system.Os.setuid(2000);
            }
            new OdinLibrary(new File(args[0])).run();
        }
        catch (Throwable error) { error.printStackTrace(); System.exit(1); }
    }
}
