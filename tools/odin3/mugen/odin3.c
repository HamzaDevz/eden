// "<Jeu>.odin3.exe" lance "<Jeu>.exe" a cote de lui et attend sa fin, puis laisse
// ..\.odin3-exit (boot.sh arrete alors Winlator et ES-DE revient) et ferme le
// bureau wine (explorer.exe), au cas ou boot.sh ne tournerait pas.
// Tant que le jeu tourne, sa fenetre perd cadre et barre de titre et se cale en
// 0,0 : avec screenSize = taille de jeu, elle remplit tout l'ecran de Winlator.
// zig cc -target x86_64-windows-gnu -O2 -s -municode -Wl,--subsystem,windows -o odin3.exe odin3.c -luser32
#include <windows.h>
#include <tlhelp32.h>
#include <wchar.h>

static BOOL CALLBACK unframe(HWND w, LPARAM pid)
{
    DWORD p = 0;
    wchar_t cls[16];
    GetWindowThreadProcessId(w, &p);
    if (p != (DWORD)pid || !IsWindowVisible(w)) return TRUE;
    if (GetClassNameW(w, cls, 16) && wcscmp(cls, L"#32770") == 0) return TRUE; // boites de dialogue
    LONG st = GetWindowLongW(w, GWL_STYLE), ex = GetWindowLongW(w, GWL_EXSTYLE);
    RECT r;
    GetWindowRect(w, &r);
    if (!(st & (WS_CAPTION | WS_THICKFRAME)) && r.left == 0 && r.top == 0) return TRUE;
    GetClientRect(w, &r);
    SetWindowLongW(w, GWL_STYLE, (st & ~(WS_CAPTION | WS_THICKFRAME | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX)) | WS_POPUP);
    SetWindowLongW(w, GWL_EXSTYLE, ex & ~(WS_EX_DLGMODALFRAME | WS_EX_CLIENTEDGE | WS_EX_STATICEDGE | WS_EX_WINDOWEDGE));
    SetWindowPos(w, HWND_TOP, 0, 0, r.right, r.bottom, SWP_FRAMECHANGED | SWP_SHOWWINDOW);
    SetForegroundWindow(w);
    SetCursorPos(r.right - 1, r.bottom - 1); // fleche de souris rangee hors champ
    return TRUE;
}

int WINAPI wWinMain(HINSTANCE inst, HINSTANCE prev, PWSTR cmd, int show)
{
    wchar_t self[MAX_PATH], dir[MAX_PATH], game[MAX_PATH], line[MAX_PATH + 4];
    const wchar_t *suffix = L".odin3.exe";
    size_t n, s = wcslen(suffix);

    GetModuleFileNameW(NULL, self, MAX_PATH);
    wcscpy(dir, self);
    wchar_t *slash = wcsrchr(dir, L'\\');
    if (slash) *slash = 0;

    wcscpy(game, self);
    n = wcslen(game);
    if (n > s && _wcsicmp(game + n - s, suffix) == 0) {
        game[n - s] = 0;
        wcscat(game, L".exe");
        swprintf(line, MAX_PATH + 4, L"\"%ls\"", game);
        STARTUPINFOW si = { sizeof(si) };
        PROCESS_INFORMATION pi;
        if (CreateProcessW(game, line, NULL, NULL, FALSE, 0, NULL, dir, &si, &pi)) {
            while (WaitForSingleObject(pi.hProcess, 300) == WAIT_TIMEOUT)
                EnumWindows(unframe, (LPARAM)pi.dwProcessId);
            CloseHandle(pi.hThread);
            CloseHandle(pi.hProcess);
        }
    }

    wchar_t mark[MAX_PATH + 16];
    swprintf(mark, MAX_PATH + 16, L"%ls\\..\\.odin3-exit", dir);
    DeleteFileW(mark);
    HANDLE f = CreateFileW(mark, GENERIC_WRITE, 0, NULL, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
    if (f != INVALID_HANDLE_VALUE) CloseHandle(f);

    HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    PROCESSENTRY32W pe = { sizeof(pe) };
    if (snap != INVALID_HANDLE_VALUE && Process32FirstW(snap, &pe)) {
        do {
            if (_wcsicmp(pe.szExeFile, L"explorer.exe") == 0) {
                HANDLE p = OpenProcess(PROCESS_TERMINATE, FALSE, pe.th32ProcessID);
                if (p) { TerminateProcess(p, 0); CloseHandle(p); }
            }
        } while (Process32NextW(snap, &pe));
        CloseHandle(snap);
    }
    return 0;
}
