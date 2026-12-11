export function buildRpiPythonApp(defaultControllerUrl: string, defaultToken: string): string {
  const safeUrl = (defaultControllerUrl || 'http://192.168.1.10:3000').replace(/"/g, '\\"');
  const safeTok = (defaultToken || '').replace(/"/g, '\\"');

  return `#!/usr/bin/env python3
"""
ZSMEBellController - Panel Alarmowy dla Raspberry Pi 2 (Debian + Ekran Dotykowy)
Samodzielna aplikacja dotykowa laczaca sie z serwerem dzwonkow przez REST API.
Wymaga wylacznie python3 oraz python3-tk (brak zewnetrznych bibliotek pip).
"""

import json
import os
import sys
import threading
import time
import tkinter as tk
import urllib.error
import urllib.request
from datetime import datetime

CONFIG_PATH = os.environ.get("ZSME_ALARM_CONFIG", "/opt/zsme-alarm-panel/config.json")
DEFAULT_URL = "${safeUrl}"
DEFAULT_TOKEN = "${safeTok}"

COLOR_PALETTE = {
    "rose": {"bg": "#be123c", "active": "#e11d48", "border": "#fda4af", "fg": "#ffffff"},
    "amber": {"bg": "#b45309", "active": "#d97706", "border": "#fcd34d", "fg": "#ffffff"},
    "violet": {"bg": "#6d28d9", "active": "#7c3aed", "border": "#c4b5fd", "fg": "#ffffff"},
    "sky": {"bg": "#0369a1", "active": "#0284c7", "border": "#7dd3fc", "fg": "#ffffff"},
    "emerald": {"bg": "#047857", "active": "#059669", "border": "#6ee7b7", "fg": "#ffffff"},
}

DEFAULT_BUTTONS = [
    {
        "id": "alarm_1",
        "action": "trigger",
        "enabled": True,
        "label": "Alarm Przeciwpozarowy",
        "shortLabel": "POZAR",
        "description": "Natychmiastowa ewakuacja budynku",
        "color": "rose",
        "confirmRequired": False,
    },
    {
        "id": "alarm_2",
        "action": "trigger",
        "enabled": True,
        "label": "Nalot z Powietrza",
        "shortLabel": "NALOT",
        "description": "Zagrozenie z powietrza / schron",
        "color": "amber",
        "confirmRequired": False,
    },
    {
        "id": "alarm_3",
        "action": "trigger",
        "enabled": True,
        "label": "Napastnik w Szkole",
        "shortLabel": "NAPASTNIK",
        "description": "Procedura Lockdown",
        "color": "violet",
        "confirmRequired": False,
    },
    {
        "id": "alarm_cancel",
        "action": "cancel",
        "enabled": True,
        "label": "Odwolanie Alarmu",
        "shortLabel": "ODWOLANIE",
        "description": "Zatrzymaj syrene i zakoncz alarm",
        "color": "emerald",
        "confirmRequired": False,
    },
]


def load_config():
    url = os.environ.get("ZSME_CONTROLLER_URL", "").strip() or DEFAULT_URL
    token = os.environ.get("ZSME_ALARM_TOKEN", "").strip() or DEFAULT_TOKEN
    source_name = os.environ.get("ZSME_PANEL_NAME", "").strip() or "Panel Dotykowy RPi"
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
                if isinstance(data.get("controllerUrl"), str) and data["controllerUrl"].strip():
                    url = data["controllerUrl"].strip()
                if isinstance(data.get("token"), str) and data["token"].strip():
                    token = data["token"].strip()
                if isinstance(data.get("sourceName"), str) and data["sourceName"].strip():
                    source_name = data["sourceName"].strip()
        except Exception as exc:
            print(f"[RPi Alarm] Blad odczytu konfiguracji: {exc}", file=sys.stderr)
    return url.rstrip("/"), token, source_name


class RpiAlarmApp:
    def __init__(self, root: tk.Tk, windowed: bool = False):
        self.root = root
        self.controller_url, self.token, self.source_name = load_config()
        self.buttons_data = list(DEFAULT_BUTTONS)
        self.active_alarm = None
        self.school_name = "ZSMEBellController"
        self.connected = False
        self.last_error = ""
        self.busy = False
        self.pending_confirm_id = None
        self.pending_confirm_until = 0.0
        self.flash_tick = False

        self.root.title("ZSME Panel Alarmowy RPi")
        self.root.configure(bg="#020617")
        if not windowed:
            self.root.attributes("-fullscreen", True)
        else:
            self.root.geometry("800x480")

        self.root.bind("<Escape>", lambda _e: self.root.attributes("-fullscreen", False))
        self.root.bind("<F11>", lambda _e: self.root.attributes("-fullscreen", True))

        # Top Status Bar
        self.top_bar = tk.Frame(self.root, bg="#0f172a", bd=0, highlightthickness=1, highlightbackground="#1e293b")
        self.top_bar.pack(fill=tk.X, padx=10, pady=(10, 6))

        self.lbl_school = tk.Label(
            self.top_bar,
            text="ZSMEBellController — Panel Alarmowy RPi",
            font=("DejaVu Sans", 14, "bold"),
            bg="#0f172a",
            fg="#f8fafc",
            anchor="w",
        )
        self.lbl_school.pack(side=tk.LEFT, padx=12, pady=8)

        self.lbl_clock = tk.Label(
            self.top_bar,
            text="--:--:--",
            font=("DejaVu Sans Mono", 16, "bold"),
            bg="#0f172a",
            fg="#fbbf24",
        )
        self.lbl_clock.pack(side=tk.RIGHT, padx=12, pady=8)

        self.lbl_conn = tk.Label(
            self.top_bar,
            text="Laczenie...",
            font=("DejaVu Sans", 11, "bold"),
            bg="#1e293b",
            fg="#94a3b8",
            padx=10,
            pady=4,
        )
        self.lbl_conn.pack(side=tk.RIGHT, padx=6, pady=8)

        # Active Alarm Banner
        self.banner = tk.Frame(self.root, bg="#0f172a", height=48, highlightthickness=1, highlightbackground="#334155")
        self.banner.pack(fill=tk.X, padx=10, pady=(0, 8))
        self.banner.pack_propagate(False)

        self.lbl_banner = tk.Label(
            self.banner,
            text="STAN NORMALNY — Brak aktywnego alarmu",
            font=("DejaVu Sans", 13, "bold"),
            bg="#0f172a",
            fg="#94a3b8",
        )
        self.lbl_banner.pack(expand=True, fill=tk.BOTH, padx=10)

        # 2x2 Touch Grid Frame
        self.grid_frame = tk.Frame(self.root, bg="#020617")
        self.grid_frame.pack(expand=True, fill=tk.BOTH, padx=10, pady=(0, 10))
        self.grid_frame.grid_rowconfigure(0, weight=1, uniform="row")
        self.grid_frame.grid_rowconfigure(1, weight=1, uniform="row")
        self.grid_columnconfigure_cfg = True
        self.grid_frame.grid_columnconfigure(0, weight=1, uniform="col")
        self.grid_frame.grid_columnconfigure(1, weight=1, uniform="col")

        self.btn_widgets = {}
        positions = [(0, 0), (0, 1), (1, 0), (1, 1)]
        for idx, (r, c) in enumerate(positions):
            btn_id = DEFAULT_BUTTONS[idx]["id"]
            card = tk.Frame(self.grid_frame, bg="#1e293b", bd=0, highlightthickness=3, highlightbackground="#334155")
            card.grid(row=r, column=c, sticky="nsew", padx=6, pady=6)

            btn = tk.Button(
                card,
                text="",
                font=("DejaVu Sans", 16, "bold"),
                relief=tk.FLAT,
                bd=0,
                wraplength=340,
                justify=tk.CENTER,
                cursor="hand2",
                command=lambda bid=btn_id: self.on_button_pressed(bid),
            )
            btn.pack(expand=True, fill=tk.BOTH, padx=4, pady=4)
            self.btn_widgets[btn_id] = (card, btn)

        self.render_buttons()
        self.schedule_clock_tick()
        self.schedule_poll()

    def api_request(self, method: str, path: str, payload=None, timeout: float = 4.0):
        url = f"{self.controller_url}{path}"
        headers = {
            "X-Alarm-Token": self.token,
            "Accept": "application/json",
        }
        body = None
        if payload is not None:
            body = json.dumps(payload).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=body, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw)

    def schedule_clock_tick(self):
        self.lbl_clock.config(text=datetime.now().strftime("%H:%M:%S"))
        if self.pending_confirm_id and time.time() > self.pending_confirm_until:
            self.pending_confirm_id = None
            self.render_buttons()
        self.flash_tick = not self.flash_tick
        self.update_banner()
        self.root.after(500, self.schedule_clock_tick)

    def schedule_poll(self):
        threading.Thread(target=self._poll_worker, daemon=True).start()
        self.root.after(1500, self.schedule_poll)

    def _poll_worker(self):
        try:
            data = self.api_request("GET", "/api/alarm-panel/state", timeout=3.0)
            self.root.after(0, lambda d=data: self._apply_state(d))
        except urllib.error.HTTPError as err:
            msg = f"Blad HTTP {err.code} (sprawdz token RPi)"
            self.root.after(0, lambda m=msg: self._apply_error(m))
        except Exception as exc:
            msg = f"Brak polaczenia z kontrolerem ({type(exc).__name__})"
            self.root.after(0, lambda m=msg: self._apply_error(m))

    def _apply_state(self, data):
        self.connected = True
        self.last_error = ""
        if isinstance(data.get("schoolName"), str):
            self.school_name = data["schoolName"]
            self.lbl_school.config(text=f"{self.school_name} — Panel Alarmowy RPi")
        if isinstance(data.get("buttons"), list) and len(data["buttons"]) >= 4:
            self.buttons_data = data["buttons"][:4]
        self.active_alarm = data.get("activeAlarm")
        self.lbl_conn.config(text="POLACZONO", bg="#064e3b", fg="#6ee7b7")
        self.render_buttons()
        self.update_banner()

    def _apply_error(self, msg: str):
        self.connected = False
        self.last_error = msg
        self.lbl_conn.config(text="OFFLINE", bg="#7f1d1d", fg="#fecaca")
        self.update_banner()

    def update_banner(self):
        if self.active_alarm and self.active_alarm.get("active"):
            label = self.active_alarm.get("label") or "ALARM AKTYWNY"
            by = self.active_alarm.get("triggeredBy") or ""
            bg = "#dc2626" if self.flash_tick else "#991b1b"
            self.banner.config(bg=bg, highlightbackground="#fecaca")
            self.lbl_banner.config(
                bg=bg,
                fg="#ffffff",
                text=f"AKTYWNY SYGNAL: {label.upper()}  |  {by}",
            )
        elif self.last_error:
            self.banner.config(bg="#451a03", highlightbackground="#f59e0b")
            self.lbl_banner.config(bg="#451a03", fg="#fde68a", text=self.last_error)
        else:
            self.banner.config(bg="#0f172a", highlightbackground="#334155")
            self.lbl_banner.config(
                bg="#0f172a",
                fg="#94a3b8",
                text="STAN NORMALNY — Dotknij przycisku, aby wywolac lub odwolac alarm",
            )

    def render_buttons(self):
        active_id = self.active_alarm.get("buttonId") if self.active_alarm and self.active_alarm.get("active") else None
        for idx, btn_cfg in enumerate(self.buttons_data):
            bid = btn_cfg.get("id") or DEFAULT_BUTTONS[idx]["id"]
            if bid not in self.btn_widgets:
                continue
            card, widget = self.btn_widgets[bid]
            enabled = bool(btn_cfg.get("enabled", True))
            color_key = btn_cfg.get("color", "rose")
            pal = COLOR_PALETTE.get(color_key, COLOR_PALETTE["rose"])

            short_lbl = str(btn_cfg.get("shortLabel") or "").strip()
            label = str(btn_cfg.get("label") or bid).strip()
            desc = str(btn_cfg.get("description") or "").strip()

            is_this_active = active_id == bid
            is_confirming = self.pending_confirm_id == bid and time.time() <= self.pending_confirm_until

            if not enabled:
                bg = "#1e293b"
                fg = "#64748b"
                border = "#334155"
                text = f"{label}\\n(Przycisk wylaczony)"
                widget.config(state=tk.DISABLED, bg=bg, fg=fg, activebackground=bg, text=text)
                card.config(bg=bg, highlightbackground=border)
                continue

            if is_confirming:
                bg = "#facc15"
                fg = "#0f172a"
                border = "#ffffff"
                text = f"DOTKNIJ PONOWNIE, ABY POTWIERDZIC:\\n{label.upper()}"
            else:
                bg = pal["bg"]
                fg = pal["fg"]
                border = "#ffffff" if is_this_active else pal["border"]
                header = f"[{short_lbl}] " if short_lbl else ""
                status_tag = "\\n>>> SYGNAL AKTYWNY <<<" if is_this_active else ""
                desc_line = f"\\n{desc}" if desc else ""
                text = f"{header}{label}{desc_line}{status_tag}"

            widget.config(
                state=tk.NORMAL,
                bg=bg,
                fg=fg,
                activebackground=pal["active"],
                activeforeground="#ffffff",
                text=text,
            )
            card.config(bg=bg, highlightbackground=border)

    def on_button_pressed(self, button_id: str):
        if self.busy:
            return
        cfg = next((b for b in self.buttons_data if b.get("id") == button_id), None)
        if not cfg or not cfg.get("enabled", True):
            return

        if cfg.get("confirmRequired") and self.pending_confirm_id != button_id:
            self.pending_confirm_id = button_id
            self.pending_confirm_until = time.time() + 5.0
            self.render_buttons()
            return

        self.pending_confirm_id = None
        self.busy = True

        def send_worker():
            try:
                res = self.api_request(
                    "POST",
                    "/api/alarm-panel/trigger",
                    {"buttonId": button_id, "source": self.source_name},
                    timeout=5.0,
                )
                self.root.after(0, lambda r=res: self._on_trigger_done(r, None))
            except Exception as exc:
                self.root.after(0, lambda e=str(exc): self._on_trigger_done(None, e))

        threading.Thread(target=send_worker, daemon=True).start()

    def _on_trigger_done(self, res, err):
        self.busy = False
        if err:
            self._apply_error(f"Blad wyslania: {err}")
            return
        if isinstance(res, dict):
            self.active_alarm = res.get("activeAlarm")
            self.connected = True
            self.last_error = ""
            self.render_buttons()
            self.update_banner()


def main():
    windowed = "--windowed" in sys.argv
    root = tk.Tk()
    RpiAlarmApp(root, windowed=windowed)
    root.mainloop()


if __name__ == "__main__":
    main()
`;
}

export function buildRpiInstallScript(defaultControllerUrl: string, defaultToken: string): string {
  const safeUrl = (defaultControllerUrl || 'http://192.168.1.10:3000').replace(/'/g, "'\\''");
  const safeTok = (defaultToken || '').replace(/'/g, "'\\''");

  return `#!/usr/bin/env bash
set -euo pipefail

# Instalator panelu alarmowego ZSMEBellController dla Raspberry Pi 2 (Debian / RPi OS)
# Uruchom jako root lub z sudo: sudo bash install_rpi_alarm.sh

APP_DIR="/opt/zsme-alarm-panel"
CONTROLLER_URL="\${1:-${safeUrl}}"
ALARM_TOKEN="\${2:-${safeTok}}"
PANEL_NAME="\${3:-Panel Dotykowy RPi 2}"
KIOSK_USER="\${SUDO_USER:-pi}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Uruchom ten skrypt z uprawnieniami root: sudo bash $0"
  exit 1
fi

echo "=== [1/4] Aktualizacja pakietow i instalacja Python3 + Tkinter (Debian RPi 2) ==="
apt-get update
apt-get install -y python3 python3-tk curl unclutter

if [ ! -d "/usr/share/xsessions" ] || [ -z "$(ls -A /usr/share/xsessions 2>/dev/null || true)" ]; then
  echo "=== Wykryto tryb terminala bez srodowiska graficznego — doinstalowuje lekkie X11 + Openbox ==="
  apt-get install -y --no-install-recommends xserver-xorg xinit openbox x11-xserver-utils
fi

echo "=== [2/4] Tworzenie katalogu $APP_DIR i konfiguracji ==="
mkdir -p "$APP_DIR"

cat > "$APP_DIR/config.json" <<EOF
{
  "controllerUrl": "$CONTROLLER_URL",
  "token": "$ALARM_TOKEN",
  "sourceName": "$PANEL_NAME"
}
EOF
chmod 640 "$APP_DIR/config.json"
chown -R "$KIOSK_USER:$KIOSK_USER" "$APP_DIR" || true

echo "=== [3/4] Zapisywanie aplikacji dotykowej rpi_alarm_panel.py ==="
cat > "$APP_DIR/rpi_alarm_panel.py" <<'PYEOF'
${buildRpiPythonApp(defaultControllerUrl, defaultToken)}
PYEOF
chmod +x "$APP_DIR/rpi_alarm_panel.py"

cat > /usr/local/bin/zsme-alarm-panel <<'BINEOF'
#!/usr/bin/env bash
exec python3 /opt/zsme-alarm-panel/rpi_alarm_panel.py "$@"
BINEOF
chmod +x /usr/local/bin/zsme-alarm-panel

echo "=== [4/4] Konfiguracja autostartu na ekranie dotykowym RPi 2 ==="
mkdir -p /etc/xdg/autostart
cat > /etc/xdg/autostart/zsme-alarm-panel.desktop <<'DESKEOF'
[Desktop Entry]
Type=Application
Name=ZSME Panel Alarmowy
Comment=Panel 4 klawiszy alarmowych ZSMEBellController
Exec=/usr/local/bin/zsme-alarm-panel
Terminal=false
X-GNOME-Autostart-enabled=true
DESKEOF

# Usluga systemd dla trybu Debian Terminal (bez pelnego pulpitu) - startuje X11 + Openbox + panel
cat > /etc/systemd/system/zsme-alarm-kiosk.service <<SVCEOF
[Unit]
Description=ZSMEBellController RPi 2 Touch Alarm Panel (X11 Kiosk)
After=network-online.target
Wants=network-online.target

[Service]
User=$KIOSK_USER
Environment=HOME=/home/$KIOSK_USER
ExecStart=/usr/bin/xinit /usr/bin/openbox-session -- :0 vt1 -nocursor
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
SVCEOF

USER_HOME="/home/$KIOSK_USER"
if [ -d "$USER_HOME" ]; then
  mkdir -p "$USER_HOME/.config/openbox"
  cat > "$USER_HOME/.config/openbox/autostart" <<'OBEOF'
xset s off &
xset -dpms &
xset s noblank &
unclutter -idle 0.5 -root &
/usr/local/bin/zsme-alarm-panel &
OBEOF
  chown -R "$KIOSK_USER:$KIOSK_USER" "$USER_HOME/.config"
fi

systemctl daemon-reload
echo ""
echo "Instalacja zakonczona pomyslnie!"
echo " - Test w oknie (na pulpicie): zsme-alarm-panel --windowed"
echo " - Pelny ekran w sesji X11:   zsme-alarm-panel"
echo " - Jesli RPi 2 uruchamia sie tylko do terminala, wlacz autostart kiosku:"
echo "     sudo systemctl enable --now zsme-alarm-kiosk.service"
`;
}
