import {
  RpiDisplayTarget,
  RpiHardwareModel,
  RpiLcd35Rotation,
  RpiRenderBackend,
} from '../types/bell';

export interface RpiScriptOptions {
  displayTarget?: RpiDisplayTarget;
  renderBackend?: RpiRenderBackend;
  hardwareModel?: RpiHardwareModel;
  lcd35Rotation?: RpiLcd35Rotation;
}

export function normalizeLcd35Rotation(value: unknown): RpiLcd35Rotation {
  const num = Number(value);
  if (num === 0 || num === 90 || num === 180 || num === 270) return num;
  return 90;
}

export function getLcd35RotationProfile(rotation?: RpiLcd35Rotation): {
  rotate: RpiLcd35Rotation;
  matrix: string;
  swapXy: boolean;
  invertX: boolean;
  invertY: boolean;
} {
  const rotate = normalizeLcd35Rotation(rotation);
  switch (rotate) {
    case 0:
      return {
        rotate: 0,
        matrix: '1 0 0 0 1 0 0 0 1',
        swapXy: false,
        invertX: false,
        invertY: false,
      };
    case 180:
      return {
        rotate: 180,
        matrix: '-1 0 1 0 -1 1 0 0 1',
        swapXy: false,
        invertX: true,
        invertY: true,
      };
    case 270:
      return {
        rotate: 270,
        matrix: '0 1 0 -1 0 1 0 0 1',
        swapXy: true,
        invertX: false,
        invertY: true,
      };
    case 90:
    default:
      return {
        rotate: 90,
        matrix: '0 -1 1 1 0 0 0 0 1',
        swapXy: true,
        invertX: true,
        invertY: false,
      };
  }
}

export function buildRpiPythonApp(
  defaultControllerUrl: string,
  defaultToken: string,
  options?: RpiScriptOptions
): string {
  const safeUrl = (defaultControllerUrl || 'http://192.168.1.10:3000').replace(/"/g, '\\"');
  const safeTok = (defaultToken || '').replace(/"/g, '\\"');
  const isLcd35 = options?.displayTarget === 'lcd35_show';
  const defaultFb =
    options?.displayTarget === 'gpio_fb1' || isLcd35 ? '/dev/fb1' : '';
  const defaultLite = options?.hardwareModel === 'rpi1_bplus' ? 'True' : 'False';
  const lcd35Profile = getLcd35RotationProfile(options?.lcd35Rotation);
  const defaultSwapXy = isLcd35 && lcd35Profile.swapXy ? 'True' : 'False';
  const defaultInvertX = isLcd35 && lcd35Profile.invertX ? 'True' : 'False';
  const defaultInvertY = isLcd35 && lcd35Profile.invertY ? 'True' : 'False';

  return `#!/usr/bin/env python3
"""
ZSMEBellController - Panel Alarmowy dla Raspberry Pi 1 B+ / 2 / 3 / 4 (Debian + Ekran Dotykowy)
Obsluguje X11 (HDMI/DSI /dev/fb0 oraz GPIO SPI TFT /dev/fb1), tryb lekki (--lite bez Openbox dla RPi 1 B+)
oraz bezposredni bufor ramki (--fbdev /dev/fb1) bez X11.
"""

import fcntl
import json
import os
import select
import struct
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime

try:
    import tkinter as tk
except ImportError:
    tk = None

CONFIG_PATH = os.environ.get("ZSME_ALARM_CONFIG", "/opt/zsme-alarm-panel/config.json")
DEFAULT_URL = "${safeUrl}"
DEFAULT_TOKEN = "${safeTok}"
DEFAULT_FBDEV = "${defaultFb}"
DEFAULT_LITE_MODE = ${defaultLite}
DEFAULT_FB_SWAP_XY = ${defaultSwapXy}
DEFAULT_FB_INVERT_X = ${defaultInvertX}
DEFAULT_FB_INVERT_Y = ${defaultInvertY}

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
    cfg = {
        "controllerUrl": os.environ.get("ZSME_CONTROLLER_URL", "").strip() or DEFAULT_URL,
        "token": os.environ.get("ZSME_ALARM_TOKEN", "").strip() or DEFAULT_TOKEN,
        "sourceName": os.environ.get("ZSME_PANEL_NAME", "").strip() or "Panel Dotykowy RPi",
        "fbdev": os.environ.get("ZSME_FBDEV", "").strip() or DEFAULT_FBDEV,
        "fbSwapXy": (os.environ.get("ZSME_FB_SWAP_XY", "") == "1") if "ZSME_FB_SWAP_XY" in os.environ else DEFAULT_FB_SWAP_XY,
        "fbInvertX": (os.environ.get("ZSME_FB_INVERT_X", "") == "1") if "ZSME_FB_INVERT_X" in os.environ else DEFAULT_FB_INVERT_X,
        "fbInvertY": (os.environ.get("ZSME_FB_INVERT_Y", "") == "1") if "ZSME_FB_INVERT_Y" in os.environ else DEFAULT_FB_INVERT_Y,
        "liteMode": os.environ.get("ZSME_LITE_MODE", "") == "1" or DEFAULT_LITE_MODE,
    }
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
                data = json.load(fh)
                if isinstance(data.get("controllerUrl"), str) and data["controllerUrl"].strip():
                    cfg["controllerUrl"] = data["controllerUrl"].strip()
                if isinstance(data.get("token"), str) and data["token"].strip():
                    cfg["token"] = data["token"].strip()
                if isinstance(data.get("sourceName"), str) and data["sourceName"].strip():
                    cfg["sourceName"] = data["sourceName"].strip()
                if isinstance(data.get("fbdev"), str) and data["fbdev"].strip():
                    cfg["fbdev"] = data["fbdev"].strip()
                if isinstance(data.get("fbSwapXy"), bool):
                    cfg["fbSwapXy"] = data["fbSwapXy"]
                if isinstance(data.get("fbInvertX"), bool):
                    cfg["fbInvertX"] = data["fbInvertX"]
                if isinstance(data.get("fbInvertY"), bool):
                    cfg["fbInvertY"] = data["fbInvertY"]
                if isinstance(data.get("liteMode"), bool):
                    cfg["liteMode"] = data["liteMode"]
        except Exception as exc:
            print(f"[RPi Alarm] Blad odczytu konfiguracji: {exc}", file=sys.stderr)
    cfg["controllerUrl"] = cfg["controllerUrl"].rstrip("/")
    return cfg


def detect_is_rpi1_bplus() -> bool:
    try:
        if hasattr(os, "uname") and os.uname().machine == "armv6l":
            return True
    except Exception:
        pass
    try:
        if os.path.exists("/proc/device-tree/model"):
            with open("/proc/device-tree/model", "rb") as fh:
                model = fh.read().decode("utf-8", errors="ignore").lower()
            if "raspberry pi model b plus" in model or "raspberry pi model b+" in model:
                return True
    except Exception:
        pass
    return False


def api_request(controller_url: str, token: str, method: str, path: str, payload=None, timeout: float = 4.0):
    url = f"{controller_url}{path}"
    headers = {
        "X-Alarm-Token": token,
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


def resolve_fb_device(explicit_dev: str = "") -> str:
    if explicit_dev and explicit_dev != "auto":
        return explicit_dev
    if os.path.exists("/dev/fb1"):
        return "/dev/fb1"
    return "/dev/fb0"


class RpiAlarmApp:
    def __init__(self, root, windowed: bool = False, lite_mode: bool = False):
        self.root = root
        cfg = load_config()
        self.controller_url = cfg["controllerUrl"]
        self.token = cfg["token"]
        self.source_name = cfg["sourceName"]
        self.lite_mode = bool(lite_mode or cfg.get("liteMode") or detect_is_rpi1_bplus())
        self.poll_interval_ms = 2500 if self.lite_mode else 1500
        self.clock_interval_ms = 1000 if self.lite_mode else 500
        self.buttons_data = list(DEFAULT_BUTTONS)
        self.active_alarm = None
        self.school_name = "ZSMEBellController"
        self.connected = False
        self.last_error = ""
        self.busy = False
        self.pending_confirm_id = None
        self.pending_confirm_until = 0.0
        self.flash_tick = False
        self._last_layout_size = (0, 0)
        self._last_render_sig = None
        self._last_banner_sig = None

        self.root.title("ZSME Panel Alarmowy RPi")
        self.root.configure(bg="#020617")

        self.root.update_idletasks()
        sw = max(320, self.root.winfo_screenwidth() or 480)
        sh = max(240, self.root.winfo_screenheight() or 320)
        print(
            f"[RPi Alarm] Start X11: {sw}x{sh}, lite={self.lite_mode}, "
            f"DISPLAY={os.environ.get('DISPLAY', '?')}, FRAMEBUFFER={os.environ.get('FRAMEBUFFER', '?')}, "
            f"URL={self.controller_url}",
            flush=True,
        )
        if not windowed:
            self.root.geometry(f"{sw}x{sh}+0+0")
            if self.lite_mode:
                # Bezposredni pelny ekran bez czekania na Openbox (idealne dla RPi 1 B+ armv6l)
                try:
                    self.root.overrideredirect(True)
                    self.root.geometry(f"{sw}x{sh}+0+0")
                except Exception:
                    pass
                self.root.after(150, lambda: self._focus_window())
            else:
                self.root.after(150, lambda: self._enter_fullscreen(sw, sh))
        else:
            self.root.geometry("480x320" if sw <= 600 else "800x480")

        self.root.bind("<Escape>", lambda _e: self._exit_fullscreen())
        self.root.bind("<F11>", lambda _e: self._enter_fullscreen(sw, sh))
        self.root.bind("<Configure>", self._on_configure)

        # Top Status Bar
        self.top_bar = tk.Frame(self.root, bg="#0f172a", bd=0, highlightthickness=1, highlightbackground="#1e293b")
        self.top_bar.pack(fill=tk.X, padx=6, pady=(6, 4))

        self.lbl_school = tk.Label(
            self.top_bar,
            text="ZSME Panel Alarmowy",
            font=("DejaVu Sans", 11, "bold"),
            bg="#0f172a",
            fg="#f8fafc",
            anchor="w",
        )
        self.lbl_school.pack(side=tk.LEFT, padx=8, pady=5)

        self.lbl_clock = tk.Label(
            self.top_bar,
            text="--:--:--",
            font=("DejaVu Sans Mono", 12, "bold"),
            bg="#0f172a",
            fg="#fbbf24",
        )
        self.lbl_clock.pack(side=tk.RIGHT, padx=8, pady=5)

        self.lbl_conn = tk.Label(
            self.top_bar,
            text="Laczenie...",
            font=("DejaVu Sans", 9, "bold"),
            bg="#1e293b",
            fg="#94a3b8",
            padx=7,
            pady=2,
        )
        self.lbl_conn.pack(side=tk.RIGHT, padx=4, pady=5)

        # Active Alarm Banner
        self.banner = tk.Frame(self.root, bg="#0f172a", height=34, highlightthickness=1, highlightbackground="#334155")
        self.banner.pack(fill=tk.X, padx=6, pady=(0, 5))
        self.banner.pack_propagate(False)

        self.lbl_banner = tk.Label(
            self.banner,
            text="STAN NORMALNY — Brak aktywnego alarmu",
            font=("DejaVu Sans", 10, "bold"),
            bg="#0f172a",
            fg="#94a3b8",
        )
        self.lbl_banner.pack(expand=True, fill=tk.BOTH, padx=6)

        # 2x2 Touch Grid Frame
        self.grid_frame = tk.Frame(self.root, bg="#020617")
        self.grid_frame.pack(expand=True, fill=tk.BOTH, padx=6, pady=(0, 6))
        self.grid_frame.grid_rowconfigure(0, weight=1, uniform="row")
        self.grid_row_cfg = True
        self.grid_frame.grid_rowconfigure(1, weight=1, uniform="row")
        self.grid_frame.grid_columnconfigure(0, weight=1, uniform="col")
        self.grid_frame.grid_columnconfigure(1, weight=1, uniform="col")

        self.btn_widgets = {}
        positions = [(0, 0), (0, 1), (1, 0), (1, 1)]
        for idx, (r, c) in enumerate(positions):
            btn_id = DEFAULT_BUTTONS[idx]["id"]
            card = tk.Frame(self.grid_frame, bg="#1e293b", bd=0, highlightthickness=2, highlightbackground="#334155")
            card.grid(row=r, column=c, sticky="nsew", padx=4, pady=4)

            btn = tk.Button(
                card,
                text="",
                font=("DejaVu Sans", 12, "bold"),
                relief=tk.FLAT,
                bd=0,
                wraplength=190,
                justify=tk.CENTER,
                cursor="hand2",
                command=lambda bid=btn_id: self.on_button_pressed(bid),
            )
            btn.pack(expand=True, fill=tk.BOTH, padx=3, pady=3)
            self.btn_widgets[btn_id] = (card, btn)

        self.apply_responsive_layout(sw, sh)
        self.render_buttons()
        self.root.update_idletasks()
        self.root.lift()
        self.schedule_clock_tick()
        self.schedule_poll()

    def _focus_window(self):
        try:
            self.root.lift()
            self.root.focus_force()
        except Exception:
            pass

    def _enter_fullscreen(self, sw: int, sh: int):
        try:
            self.root.geometry(f"{sw}x{sh}+0+0")
            self.root.attributes("-fullscreen", True)
        except Exception as exc:
            print(f"[RPi Alarm] Ostrzezenie fullscreen: {exc}", flush=True)
            try:
                self.root.geometry(f"{sw}x{sh}+0+0")
                self.root.overrideredirect(True)
            except Exception:
                pass
        self._focus_window()

    def _exit_fullscreen(self):
        try:
            self.root.overrideredirect(False)
            self.root.attributes("-fullscreen", False)
        except Exception:
            pass

    def _on_configure(self, event):
        if event.widget is not self.root:
            return
        w, h = event.width, event.height
        if w < 100 or h < 100:
            return
        lw, lh = self._last_layout_size
        if abs(w - lw) >= 24 or abs(h - lh) >= 24:
            self.apply_responsive_layout(w, h)

    def apply_responsive_layout(self, w: int, h: int):
        self._last_layout_size = (w, h)
        if w <= 360 or h <= 260:
            # 2.8" 320x240 GPIO TFT
            title_sz, clock_sz, conn_sz, banner_sz, btn_sz = 8, 9, 7, 8, 9
            banner_h, outer_pad, card_pad = 24, 3, 2
        elif w <= 560 or h <= 380:
            # 3.5" 480x320 GPIO TFT
            title_sz, clock_sz, conn_sz, banner_sz, btn_sz = 10, 11, 8, 9, 11
            banner_h, outer_pad, card_pad = 30, 5, 3
        else:
            # 5"/7" 800x480 or HDMI
            title_sz, clock_sz, conn_sz, banner_sz, btn_sz = 14, 16, 11, 13, 16
            banner_h, outer_pad, card_pad = 46, 10, 6

        wrap = max(120, int((w - outer_pad * 2) * 0.44))
        self.top_bar.pack_configure(padx=outer_pad, pady=(outer_pad, max(2, outer_pad // 2)))
        self.lbl_school.config(font=("DejaVu Sans", title_sz, "bold"))
        self.lbl_clock.config(font=("DejaVu Sans Mono", clock_sz, "bold"))
        self.lbl_conn.config(font=("DejaVu Sans", conn_sz, "bold"))
        self.banner.config(height=banner_h)
        self.banner.pack_configure(padx=outer_pad, pady=(0, max(3, outer_pad // 2)))
        self.lbl_banner.config(font=("DejaVu Sans", banner_sz, "bold"))
        self.grid_frame.pack_configure(padx=outer_pad, pady=(0, outer_pad))

        for card, widget in self.btn_widgets.values():
            card.grid_configure(padx=card_pad, pady=card_pad)
            widget.config(font=("DejaVu Sans", btn_sz, "bold"), wraplength=wrap)

    def schedule_clock_tick(self):
        self.lbl_clock.config(text=datetime.now().strftime("%H:%M:%S"))
        if self.pending_confirm_id and time.time() > self.pending_confirm_until:
            self.pending_confirm_id = None
            self.render_buttons()
        if self.active_alarm and self.active_alarm.get("active"):
            self.flash_tick = not self.flash_tick
            self.update_banner()
        elif self._last_banner_sig is None:
            self.update_banner()
        self.root.after(self.clock_interval_ms, self.schedule_clock_tick)

    def schedule_poll(self):
        threading.Thread(target=self._poll_worker, daemon=True).start()
        self.root.after(self.poll_interval_ms, self.schedule_poll)

    def _poll_worker(self):
        try:
            timeout = 4.5 if self.lite_mode else 3.0
            data = api_request(self.controller_url, self.token, "GET", "/api/alarm-panel/state", timeout=timeout)
            self.root.after(0, lambda d=data: self._apply_state(d))
        except urllib.error.HTTPError as err:
            msg = f"Blad HTTP {err.code} (sprawdz token RPi)"
            self.root.after(0, lambda m=msg: self._apply_error(m))
        except Exception as exc:
            msg = f"Brak polaczenia ({type(exc).__name__})"
            self.root.after(0, lambda m=msg: self._apply_error(m))

    def _apply_state(self, data):
        self.connected = True
        self.last_error = ""
        if isinstance(data.get("schoolName"), str):
            self.school_name = data["schoolName"]
            compact = self._last_layout_size[0] <= 560
            suffix = "RPi" if compact else "Panel Alarmowy RPi"
            new_title = f"{self.school_name} — {suffix}"
            if self.lbl_school.cget("text") != new_title:
                self.lbl_school.config(text=new_title)
        if isinstance(data.get("buttons"), list) and len(data["buttons"]) >= 4:
            self.buttons_data = data["buttons"][:4]
        self.active_alarm = data.get("activeAlarm")
        conn_txt = "OK" if self._last_layout_size[0] <= 400 else "POLACZONO"
        if self.lbl_conn.cget("text") != conn_txt:
            self.lbl_conn.config(text=conn_txt, bg="#064e3b", fg="#6ee7b7")
        self.render_buttons()
        self.update_banner()

    def _apply_error(self, msg: str):
        self.connected = False
        self.last_error = msg
        if self.lbl_conn.cget("text") != "OFFLINE":
            self.lbl_conn.config(text="OFFLINE", bg="#7f1d1d", fg="#fecaca")
        self.update_banner()

    def update_banner(self):
        if self.active_alarm and self.active_alarm.get("active"):
            label = self.active_alarm.get("label") or "ALARM AKTYWNY"
            by = self.active_alarm.get("triggeredBy") or ""
            bg = "#dc2626" if self.flash_tick else "#991b1b"
            border = "#fecaca"
            fg = "#ffffff"
            txt = f"AKTYWNY: {label.upper()}" if self._last_layout_size[0] <= 520 else f"AKTYWNY SYGNAL: {label.upper()}  |  {by}"
        elif self.last_error:
            bg, border, fg = "#451a03", "#f59e0b", "#fde68a"
            txt = self.last_error
        else:
            bg, border, fg = "#0f172a", "#334155", "#94a3b8"
            txt = "STAN NORMALNY — Dotknij przycisku" if self._last_layout_size[0] <= 520 else "STAN NORMALNY — Dotknij przycisku, aby wywolac lub odwolac alarm"
        sig = (bg, border, fg, txt)
        if sig == self._last_banner_sig:
            return
        self._last_banner_sig = sig
        self.banner.config(bg=bg, highlightbackground=border)
        self.lbl_banner.config(bg=bg, fg=fg, text=txt)

    def render_buttons(self):
        active_id = self.active_alarm.get("buttonId") if self.active_alarm and self.active_alarm.get("active") else None
        compact = self._last_layout_size[0] <= 520
        sig = (
            compact,
            active_id,
            self.pending_confirm_id if (self.pending_confirm_id and time.time() <= self.pending_confirm_until) else None,
            tuple(
                (b.get("id"), bool(b.get("enabled", True)), b.get("color"), b.get("shortLabel"), b.get("label"), b.get("description"))
                for b in self.buttons_data
            ),
        )
        if sig == self._last_render_sig:
            return
        self._last_render_sig = sig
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
                bg, fg, border = "#1e293b", "#64748b", "#334155"
                text = f"{label}\\n(Wylaczony)"
                widget.config(state=tk.DISABLED, bg=bg, fg=fg, activebackground=bg, text=text)
                card.config(bg=bg, highlightbackground=border)
                continue

            if is_confirming:
                bg, fg, border = "#facc15", "#0f172a", "#ffffff"
                text = f"DOTKNIJ PONOWNIE:\\n{label.upper()}"
            else:
                bg = pal["bg"]
                fg = pal["fg"]
                border = "#ffffff" if is_this_active else pal["border"]
                header = f"[{short_lbl}] " if (short_lbl and not compact) else ""
                status_tag = "\\n>>> AKTYWNY <<<" if is_this_active else ""
                desc_line = f"\\n{desc}" if (desc and not compact) else ""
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
                res = api_request(
                    self.controller_url,
                    self.token,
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


class DirectFramebufferApp:
    """Bezposredni renderer GPIO /dev/fb1 lub /dev/fb0 bez serwera X11."""

    FBIOGET_VSCREENINFO = 0x4600
    FBIOGET_FSCREENINFO = 0x4602

    def __init__(
        self,
        fb_device: str,
        swap_xy: bool = False,
        invert_x: bool = False,
        invert_y: bool = False,
        lite_mode: bool = False,
    ):
        try:
            from PIL import Image, ImageDraw, ImageFont
        except ImportError:
            print("BLAD: Tryb --fbdev wymaga python3-pil. Zainstaluj: sudo apt-get install -y python3-pil python3-evdev", file=sys.stderr)
            sys.exit(1)

        self.Image = Image
        self.ImageDraw = ImageDraw
        self.ImageFont = ImageFont

        cfg = load_config()
        self.controller_url = cfg["controllerUrl"]
        self.token = cfg["token"]
        self.source_name = cfg["sourceName"]
        self.lite_mode = bool(lite_mode or cfg.get("liteMode") or detect_is_rpi1_bplus())
        self.poll_interval = 2.5 if self.lite_mode else 1.5
        self.fb_device = resolve_fb_device(fb_device or cfg.get("fbdev") or "")
        self.swap_xy = swap_xy or bool(cfg.get("fbSwapXy"))
        self.invert_x = invert_x or bool(cfg.get("fbInvertX"))
        self.invert_y = invert_y or bool(cfg.get("fbInvertY"))

        self.buttons_data = list(DEFAULT_BUTTONS)
        self.active_alarm = None
        self.school_name = "ZSMEBellController"
        self.connected = False
        self.last_error = ""
        self.busy = False
        self.pending_confirm_id = None
        self.pending_confirm_until = 0.0
        self.flash_tick = False
        self.dirty = True
        self.lock = threading.Lock()
        self.btn_rects = {}

        fb_wait_deadline = time.time() + 15.0
        while not os.path.exists(self.fb_device) and time.time() < fb_wait_deadline:
            print(f"[RPi Alarm FBDEV] Oczekiwanie na {self.fb_device}...", flush=True)
            time.sleep(0.5)
        self.fb_fd = os.open(self.fb_device, os.O_RDWR)
        vbuf = bytearray(160)
        fcntl.ioctl(self.fb_fd, self.FBIOGET_VSCREENINFO, vbuf)
        v = struct.unpack("40I", vbuf)
        self.width = max(1, v[0])
        self.height = max(1, v[1])
        self.bpp = v[6]
        self.red_offset = v[8]
        self.blue_offset = v[14]

        fbuf = bytearray(80)
        fcntl.ioctl(self.fb_fd, self.FBIOGET_FSCREENINFO, fbuf)
        fix_fmt = "16sL4I3H2xI"
        fix_sz = struct.calcsize(fix_fmt)
        fix = struct.unpack(fix_fmt, fbuf[:fix_sz])
        self.line_length = fix[9] or (self.width * max(1, self.bpp // 8))

        self.font_bold = self._load_font("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf")
        self.font_reg = self._load_font("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
        self.font_mono = self._load_font("/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf")
        print(f"[RPi Alarm FBDEV] Ekran: {self.fb_device} ({self.width}x{self.height}, {self.bpp}bpp)")

    def _load_font(self, path: str):
        return path if os.path.exists(path) else None

    def _get_font(self, font_path, size: int):
        if font_path:
            try:
                return self.ImageFont.truetype(font_path, size)
            except Exception:
                pass
        return self.ImageFont.load_default()

    def _wrap_lines(self, draw, text: str, font, max_w: int):
        words = text.split()
        if not words:
            return []
        lines = []
        curr = words[0]
        for w in words[1:]:
            candidate = f"{curr} {w}"
            bbox = draw.textbbox((0, 0), candidate, font=font)
            if (bbox[2] - bbox[0]) <= max_w:
                curr = candidate
            else:
                lines.append(curr)
                curr = w
        lines.append(curr)
        return lines

    def _write_frame(self, img):
        if self.bpp == 16:
            raw_mode = "RGB;16" if self.red_offset == 0 else "BGR;16"
            raw = img.tobytes("raw", raw_mode)
            row_bytes = self.width * 2
        elif self.bpp == 32:
            raw_mode = "RGBX" if self.red_offset == 0 else "BGRX"
            raw = img.tobytes("raw", raw_mode)
            row_bytes = self.width * 4
        else:
            raw = img.convert("RGB").tobytes()
            row_bytes = self.width * 3

        if self.line_length == row_bytes:
            os.lseek(self.fb_fd, 0, os.SEEK_SET)
            os.write(self.fb_fd, raw)
        else:
            pad = b"\\x00" * max(0, self.line_length - row_bytes)
            out = bytearray()
            for y in range(self.height):
                start = y * row_bytes
                out.extend(raw[start : start + row_bytes])
                if pad:
                    out.extend(pad)
            os.lseek(self.fb_fd, 0, os.SEEK_SET)
            os.write(self.fb_fd, bytes(out))

    def render(self):
        with self.lock:
            w, h = self.width, self.height
            compact = w <= 520 or h <= 360
            pad = 4 if compact else 8
            top_h = 30 if compact else 48
            banner_h = 26 if compact else 40

            img = self.Image.new("RGB", (w, h), "#020617")
            draw = self.ImageDraw.Draw(img)

            f_title = self._get_font(self.font_bold, 11 if compact else 18)
            f_clock = self._get_font(self.font_mono, 12 if compact else 20)
            f_conn = self._get_font(self.font_bold, 9 if compact else 13)
            f_banner = self._get_font(self.font_bold, 10 if compact else 15)
            f_btn = self._get_font(self.font_bold, 12 if compact else 20)
            f_desc = self._get_font(self.font_reg, 9 if compact else 13)

            # Top bar
            draw.rectangle([pad, pad, w - pad, pad + top_h], fill="#0f172a", outline="#1e293b", width=1)
            title_txt = f"{self.school_name}" if compact else f"{self.school_name} — Panel Alarmowy RPi"
            draw.text((pad + 8, pad + top_h // 2), title_txt, fill="#f8fafc", font=f_title, anchor="lm")

            clock_txt = datetime.now().strftime("%H:%M:%S")
            draw.text((w - pad - 8, pad + top_h // 2), clock_txt, fill="#fbbf24", font=f_clock, anchor="rm")

            conn_txt = "OK" if self.connected else "OFFLINE"
            conn_bg = "#064e3b" if self.connected else "#7f1d1d"
            conn_fg = "#6ee7b7" if self.connected else "#fecaca"
            cx1 = w - pad - (76 if compact else 120)
            cx0 = cx1 - (42 if compact else 72)
            draw.rectangle([cx0, pad + 5, cx1, pad + top_h - 5], fill=conn_bg)
            draw.text(((cx0 + cx1) // 2, pad + top_h // 2), conn_txt, fill=conn_fg, font=f_conn, anchor="mm")

            # Banner
            by0 = pad + top_h + 4
            by1 = by0 + banner_h
            if self.active_alarm and self.active_alarm.get("active"):
                b_bg = "#dc2626" if self.flash_tick else "#991b1b"
                b_border = "#fecaca"
                b_fg = "#ffffff"
                b_txt = f"AKTYWNY: {(self.active_alarm.get('label') or 'ALARM').upper()}"
            elif self.last_error:
                b_bg, b_border, b_fg = "#451a03", "#f59e0b", "#fde68a"
                b_txt = self.last_error
            else:
                b_bg, b_border, b_fg = "#0f172a", "#334155", "#94a3b8"
                b_txt = "STAN NORMALNY — Dotknij przycisku"
            draw.rectangle([pad, by0, w - pad, by1], fill=b_bg, outline=b_border, width=1)
            draw.text((w // 2, (by0 + by1) // 2), b_txt, fill=b_fg, font=f_banner, anchor="mm")

            # 2x2 Grid
            gy0 = by1 + 5
            gw = (w - pad * 3) // 2
            gh = (h - gy0 - pad * 2) // 2
            active_id = self.active_alarm.get("buttonId") if self.active_alarm and self.active_alarm.get("active") else None
            coords = [(0, 0), (1, 0), (0, 1), (1, 1)]
            new_rects = {}

            for idx, btn_cfg in enumerate(self.buttons_data[:4]):
                bid = btn_cfg.get("id") or DEFAULT_BUTTONS[idx]["id"]
                col, row = coords[idx]
                x0 = pad + col * (gw + pad)
                y0 = gy0 + row * (gh + pad)
                x1 = x0 + gw
                y1 = y0 + gh
                new_rects[bid] = (x0, y0, x1, y1)

                enabled = bool(btn_cfg.get("enabled", True))
                pal = COLOR_PALETTE.get(btn_cfg.get("color", "rose"), COLOR_PALETTE["rose"])
                label = str(btn_cfg.get("label") or bid).strip()
                desc = str(btn_cfg.get("description") or "").strip()
                is_active = active_id == bid
                is_confirm = self.pending_confirm_id == bid and time.time() <= self.pending_confirm_until

                if not enabled:
                    bg, fg, border = "#1e293b", "#64748b", "#334155"
                    main_txt = f"{label} (Wylaczony)"
                    sub_txt = ""
                elif is_confirm:
                    bg, fg, border = "#facc15", "#0f172a", "#ffffff"
                    main_txt = f"POTWIERDZ: {label.upper()}"
                    sub_txt = "Dotknij ponownie"
                else:
                    bg, fg = pal["bg"], pal["fg"]
                    border = "#ffffff" if is_active else pal["border"]
                    main_txt = label
                    sub_txt = ">>> SYGNAL AKTYWNY <<<" if is_active else ("" if compact else desc)

                draw.rectangle([x0, y0, x1, y1], fill=bg, outline=border, width=3 if is_active else 2)
                lines = self._wrap_lines(draw, main_txt, f_btn, gw - 16)
                line_h = 16 if compact else 26
                total_h = len(lines) * line_h + (16 if sub_txt else 0)
                cur_y = (y0 + y1) // 2 - total_h // 2 + line_h // 2
                for line in lines:
                    draw.text(((x0 + x1) // 2, cur_y), line, fill=fg, font=f_btn, anchor="mm")
                    cur_y += line_h
                if sub_txt:
                    draw.text(((x0 + x1) // 2, cur_y + 4), sub_txt, fill=fg, font=f_desc, anchor="mm")

            self.btn_rects = new_rects
            self.dirty = False

        self._write_frame(img)

    def _poll_loop(self):
        last_sig = None
        while True:
            try:
                timeout = 4.5 if self.lite_mode else 3.0
                data = api_request(self.controller_url, self.token, "GET", "/api/alarm-panel/state", timeout=timeout)
                with self.lock:
                    new_school = data["schoolName"] if isinstance(data.get("schoolName"), str) else self.school_name
                    new_buttons = data["buttons"][:4] if isinstance(data.get("buttons"), list) and len(data["buttons"]) >= 4 else self.buttons_data
                    new_alarm = data.get("activeAlarm")
                    sig = json.dumps([True, "", new_school, new_alarm, new_buttons], sort_keys=True)
                    self.connected = True
                    self.last_error = ""
                    self.school_name = new_school
                    self.buttons_data = new_buttons
                    self.active_alarm = new_alarm
                    if sig != last_sig:
                        last_sig = sig
                        self.dirty = True
            except urllib.error.HTTPError as err:
                msg = f"Blad HTTP {err.code} (token RPi)"
                with self.lock:
                    if self.connected or self.last_error != msg:
                        self.connected = False
                        self.last_error = msg
                        last_sig = None
                        self.dirty = True
            except Exception as exc:
                msg = f"Brak polaczenia ({type(exc).__name__})"
                with self.lock:
                    if self.connected or self.last_error != msg:
                        self.connected = False
                        self.last_error = msg
                        last_sig = None
                        self.dirty = True
            time.sleep(self.poll_interval)

    def _trigger_button(self, bid: str):
        with self.lock:
            if self.busy:
                return
            cfg = next((b for b in self.buttons_data if b.get("id") == bid), None)
            if not cfg or not cfg.get("enabled", True):
                return
            if cfg.get("confirmRequired") and self.pending_confirm_id != bid:
                self.pending_confirm_id = bid
                self.pending_confirm_until = time.time() + 5.0
                self.dirty = True
                return
            self.pending_confirm_id = None
            self.busy = True

        def worker():
            try:
                res = api_request(
                    self.controller_url,
                    self.token,
                    "POST",
                    "/api/alarm-panel/trigger",
                    {"buttonId": bid, "source": self.source_name},
                    timeout=5.0,
                )
                with self.lock:
                    if isinstance(res, dict):
                        self.active_alarm = res.get("activeAlarm")
                    self.connected = True
                    self.last_error = ""
                    self.dirty = True
            except Exception as exc:
                with self.lock:
                    self.last_error = f"Blad wyslania: {exc}"
                    self.dirty = True
            finally:
                with self.lock:
                    self.busy = False

        threading.Thread(target=worker, daemon=True).start()

    def _touch_loop(self):
        try:
            import evdev
            from evdev import ecodes
        except ImportError:
            print("[RPi Alarm FBDEV] Brak python3-evdev — dotyk wylaczony (sudo apt-get install -y python3-evdev)", file=sys.stderr)
            return

        devices = []
        for path in evdev.list_devices():
            try:
                dev = evdev.InputDevice(path)
                caps = dev.capabilities()
                if ecodes.EV_ABS in caps and ecodes.EV_KEY in caps:
                    abs_codes = {c[0] if isinstance(c, tuple) else c for c in caps[ecodes.EV_ABS]}
                    if ecodes.ABS_X in abs_codes or ecodes.ABS_MT_POSITION_X in abs_codes:
                        devices.append(dev)
                        print(f"[RPi Alarm FBDEV] Wykryto ekran dotykowy: {dev.path} ({dev.name})")
            except Exception:
                pass

        if not devices:
            print("[RPi Alarm FBDEV] Nie wykryto urzadzenia dotykowego EV_ABS w /dev/input/event*", file=sys.stderr)
            return

        state_map = {}
        for dev in devices:
            caps = dev.capabilities(absinfo=True).get(ecodes.EV_ABS, [])
            abs_info = {code: info for code, info in caps}
            x_code = ecodes.ABS_MT_POSITION_X if ecodes.ABS_MT_POSITION_X in abs_info else ecodes.ABS_X
            y_code = ecodes.ABS_MT_POSITION_Y if ecodes.ABS_MT_POSITION_Y in abs_info else ecodes.ABS_Y
            xi = abs_info.get(x_code)
            yi = abs_info.get(y_code)
            state_map[dev.fd] = {
                "dev": dev,
                "xmin": xi.min if xi else 0,
                "xmax": max(1, (xi.max if xi else self.width)),
                "ymin": yi.min if yi else 0,
                "ymax": max(1, (yi.max if yi else self.height)),
                "rx": 0,
                "ry": 0,
                "pressed": False,
                "last_tap": 0.0,
            }

        while True:
            r, _, _ = select.select(list(state_map.keys()), [], [], 1.0)
            for fd in r:
                st = state_map[fd]
                try:
                    for ev in st["dev"].read():
                        if ev.type == ecodes.EV_ABS:
                            if ev.code in (ecodes.ABS_X, ecodes.ABS_MT_POSITION_X):
                                st["rx"] = ev.value
                            elif ev.code in (ecodes.ABS_Y, ecodes.ABS_MT_POSITION_Y):
                                st["ry"] = ev.value
                        elif ev.type == ecodes.EV_KEY and ev.code == ecodes.BTN_TOUCH:
                            if ev.value == 1:
                                st["pressed"] = True
                            elif ev.value == 0:
                                st["pressed"] = False
                        elif ev.type == ecodes.EV_SYN and ev.code == ecodes.SYN_REPORT and st["pressed"]:
                            now = time.time()
                            if now - st["last_tap"] > 0.45:
                                st["last_tap"] = now
                                st["pressed"] = False
                                nx = (st["rx"] - st["xmin"]) / max(1, st["xmax"] - st["xmin"])
                                ny = (st["ry"] - st["ymin"]) / max(1, st["ymax"] - st["ymin"])
                                if self.swap_xy:
                                    nx, ny = ny, nx
                                if self.invert_x:
                                    nx = 1.0 - nx
                                if self.invert_y:
                                    ny = 1.0 - ny
                                px = int(max(0.0, min(1.0, nx)) * self.width)
                                py = int(max(0.0, min(1.0, ny)) * self.height)
                                for bid, (x0, y0, x1, y1) in list(self.btn_rects.items()):
                                    if x0 <= px <= x1 and y0 <= py <= y1:
                                        self._trigger_button(bid)
                                        break
                except Exception:
                    pass

    def run(self):
        threading.Thread(target=self._poll_loop, daemon=True).start()
        threading.Thread(target=self._touch_loop, daemon=True).start()
        last_sec = ""
        while True:
            now_sec = datetime.now().strftime("%H:%M:%S")
            with self.lock:
                if self.pending_confirm_id and time.time() > self.pending_confirm_until:
                    self.pending_confirm_id = None
                    self.dirty = True
                if now_sec != last_sec:
                    last_sec = now_sec
                    self.flash_tick = not self.flash_tick
                    self.dirty = True
                should_draw = self.dirty
            if should_draw:
                self.render()
            time.sleep(0.25 if self.lite_mode else 0.15)


def main():
    args = sys.argv[1:]
    windowed = "--windowed" in args
    lite_mode = "--lite" in args
    use_fbdev = "--fbdev" in args
    fb_dev = ""
    if use_fbdev:
        idx = args.index("--fbdev")
        if idx + 1 < len(args) and not args[idx + 1].startswith("-"):
            fb_dev = args[idx + 1]

    if use_fbdev or tk is None or (not os.environ.get("DISPLAY") and os.path.exists("/dev/fb1")):
        app = DirectFramebufferApp(
            fb_device=fb_dev,
            swap_xy="--swap-xy" in args,
            invert_x="--invert-x" in args,
            invert_y="--invert-y" in args,
            lite_mode=lite_mode,
        )
        app.run()
        return

    try:
        root = tk.Tk()
        RpiAlarmApp(root, windowed=windowed, lite_mode=lite_mode)
        root.mainloop()
    except Exception:
        import traceback
        print("[RPi Alarm] Blad krytyczny GUI Tkinter:", file=sys.stderr, flush=True)
        traceback.print_exc()
        sys.exit(1)


if __name__ == "__main__":
    main()
`;
}

export function buildLcd35DriverScript(options?: {
  defaultRotate?: RpiLcd35Rotation;
  defaultMode?: 'install' | 'rotate' | 'hdmi';
}): string {
  const defaultRotate = normalizeLcd35Rotation(options?.defaultRotate);
  const defaultMode =
    options?.defaultMode === 'hdmi' || options?.defaultMode === 'rotate'
      ? options.defaultMode
      : 'install';

  return `#!/usr/bin/env bash
set -euo pipefail

# Sterownik ekranu LCD35-show (3.5" SPI TFT 480x320, ILI9486 + ADS7846/XPT2046)
# Kompatybilny z Raspberry Pi 1 B+ / 2 / 3 / 4 (Debian 11/12/13, RPi OS Bullseye/Bookworm/Trixie)
# Uzycie:
#   sudo bash install_lcd35_show.sh                # instalacja z domyslna orientacja (${defaultRotate} st.)
#   sudo bash install_lcd35_show.sh install 270    # instalacja z obrotem 0 / 90 / 180 / 270
#   sudo bash install_lcd35_show.sh 180            # zmiana obrotu ekranu i dotyku
#   sudo bash install_lcd35_show.sh rotate 90      # zmiana obrotu ekranu i dotyku
#   sudo bash install_lcd35_show.sh hdmi           # przywrocenie wyjscia HDMI (odpowiednik LCD-hdmi)

ARG1="\${1:-${defaultMode}}"
ARG2="\${2:-}"

MODE="install"
ROTATE="${defaultRotate}"
case "$ARG1" in
  0|90|180|270)
    MODE="rotate"
    ROTATE="$ARG1"
    ;;
  install|setup)
    MODE="install"
    [ -n "$ARG2" ] && ROTATE="$ARG2"
    ;;
  rotate)
    MODE="rotate"
    [ -n "$ARG2" ] && ROTATE="$ARG2"
    ;;
  hdmi|uninstall|restore)
    MODE="hdmi"
    ;;
  --help|-h|help)
    echo "Uzycie: sudo bash $0 [install [0|90|180|270] | rotate <0|90|180|270> | 0|90|180|270 | hdmi]"
    exit 0
    ;;
  *)
    echo "Nieznany argument: $ARG1 (dozwolone: install, rotate, 0, 90, 180, 270, hdmi)"
    exit 1
    ;;
esac

case "$ROTATE" in
  0|90|180|270) ;;
  *)
    echo "Nieprawidlowy kat obrotu: $ROTATE (dozwolone: 0, 90, 180, 270)"
    exit 1
    ;;
esac

if [ "$(id -u)" -ne 0 ]; then
  echo "Uruchom ten skrypt z uprawnieniami root: sudo bash $0"
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Brak python3 — instaluje..."
  apt-get update && apt-get install -y --no-install-recommends python3
fi

# Wykryj katalog boot (/boot/firmware na Bookworm/Trixie lub /boot na starszych)
if [ -f /boot/firmware/config.txt ]; then
  BOOT_DIR="/boot/firmware"
elif [ -f /boot/config.txt ]; then
  BOOT_DIR="/boot"
else
  echo "BLAD: Nie znaleziono /boot/firmware/config.txt ani /boot/config.txt."
  exit 1
fi

CONFIG_TXT="$BOOT_DIR/config.txt"
CMDLINE_TXT="$BOOT_DIR/cmdline.txt"
OVERLAYS_DIR="$BOOT_DIR/overlays"
STATE_FILE="/etc/zsme-lcd35.conf"
CAL_FILE="/etc/X11/xorg.conf.d/99-calibration.conf"
FBDEV_CONF="/etc/X11/xorg.conf.d/99-zsme-fbdev.conf"
APP_CONFIG="/opt/zsme-alarm-panel/config.json"

mkdir -p "$OVERLAYS_DIR" /etc/X11 /etc/X11/xorg.conf.d

# Jednorazowa kopia zapasowa oryginalnych plikow boot
if [ ! -f "$CONFIG_TXT.zsme-bak" ]; then
  cp -a "$CONFIG_TXT" "$CONFIG_TXT.zsme-bak"
fi
if [ -f "$CMDLINE_TXT" ] && [ ! -f "$CMDLINE_TXT.zsme-bak" ]; then
  cp -a "$CMDLINE_TXT" "$CMDLINE_TXT.zsme-bak"
fi

# Funkcja do wyznaczania parametrow dotyku dla danego kata obrotu LCD35-show
case "$ROTATE" in
  0)
    TOUCH_MATRIX="1 0 0 0 1 0 0 0 1"
    FB_SWAP_XY="false"
    FB_INVERT_X="false"
    FB_INVERT_Y="false"
    ;;
  180)
    TOUCH_MATRIX="-1 0 1 0 -1 1 0 0 1"
    FB_SWAP_XY="false"
    FB_INVERT_X="true"
    FB_INVERT_Y="true"
    ;;
  270)
    TOUCH_MATRIX="0 1 0 -1 0 1 0 0 1"
    FB_SWAP_XY="true"
    FB_INVERT_X="false"
    FB_INVERT_Y="true"
    ;;
  90|*)
    TOUCH_MATRIX="0 -1 1 1 0 0 0 0 1"
    FB_SWAP_XY="true"
    FB_INVERT_X="true"
    FB_INVERT_Y="false"
    ;;
esac

if [ "$MODE" = "hdmi" ]; then
  echo "=== [LCD35-show] Przywracanie wyjscia HDMI (dezaktywacja sterownika GPIO TFT) ==="
  python3 - "$CONFIG_TXT" "$CMDLINE_TXT" "$APP_CONFIG" <<'PYRESTORE'
import json
import os
import re
import sys

cfg_path, cmd_path, app_cfg_path = sys.argv[1:4]
START = "# >>> ZSME LCD35-show START"
END = "# <<< ZSME LCD35-show END"

with open(cfg_path, "r", encoding="utf-8", errors="ignore") as f:
    lines = f.read().splitlines()

out = []
skip = False
for line in lines:
    if line.strip() == START:
        skip = True
        continue
    if line.strip() == END:
        skip = False
        continue
    if skip:
        continue
    if line.startswith("# zsme-lcd35-disabled:"):
        out.append(line[len("# zsme-lcd35-disabled:"):].lstrip())
    else:
        out.append(line)

new_cfg = "\\n".join(out) + "\\n"
with open(cfg_path, "w", encoding="utf-8") as f:
    f.write(new_cfg)

if os.path.exists(cmd_path):
    with open(cmd_path, "r", encoding="utf-8", errors="ignore") as f:
        cmd = " ".join(f.read().split())
    cmd = re.sub(r"\\s*fbcon=map:10\\b", "", cmd)
    cmd = re.sub(r"\\s*fbcon=font:ProFont6x11\\b", "", cmd)
    cmd = " ".join(cmd.split())
    with open(cmd_path, "w", encoding="utf-8") as f:
        f.write(cmd + "\\n")

if os.path.exists(app_cfg_path):
    try:
        with open(app_cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        data["fbdev"] = "/dev/fb0"
        data["displayTarget"] = "hdmi_fb0"
        data["fbSwapXy"] = False
        data["fbInvertX"] = False
        data["fbInvertY"] = False
        with open(app_cfg_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\\n")
    except Exception:
        pass
PYRESTORE

  rm -f "$FBDEV_CONF" "$STATE_FILE"
  for fbt in /usr/share/X11/xorg.conf.d/99-fbturbo.conf.zsme-bak /etc/X11/xorg.conf.d/99-fbturbo.conf.zsme-bak; do
    if [ -f "$fbt" ]; then
      mv "$fbt" "\${fbt%.zsme-bak}" || true
    fi
  done
  if [ -f "$CAL_FILE.zsme-bak" ]; then
    mv "$CAL_FILE.zsme-bak" "$CAL_FILE" || true
  elif [ -f "$CAL_FILE" ] && grep -q "ZSME LCD35-show" "$CAL_FILE" 2>/dev/null; then
    rm -f "$CAL_FILE"
  fi
  echo "Przywrocono konfiguracje HDMI. Wykonaj restart: sudo reboot"
  exit 0
fi

echo "=== [LCD35-show] Konfiguracja sterownika 3.5\\" SPI TFT (tryb=$MODE, obrot=\${ROTATE} st.) ==="
echo "Katalog boot: $BOOT_DIR"

# Wybor / pobranie nakladki Device Tree (tft35a -> waveshare35a -> piscreen)
OVERLAY_NAME=""
OVERLAY_LINE=""

if [ -f "$OVERLAYS_DIR/tft35a.dtbo" ]; then
  OVERLAY_NAME="tft35a"
  OVERLAY_LINE="dtoverlay=tft35a:rotate=$ROTATE"
  echo "Znaleziono lokalna nakladke: $OVERLAYS_DIR/tft35a.dtbo"
elif command -v curl >/dev/null 2>&1; then
  TMP_DTB="$(mktemp)"
  echo "Proba pobrania nakladki tft35a.dtbo z repozytorium goodtft/LCD-show..."
  if curl -fsSL --max-time 15 "https://raw.githubusercontent.com/goodtft/LCD-show/master/usr/tft35a-overlay.dtb" -o "$TMP_DTB" 2>/dev/null; then
    if python3 - "$TMP_DTB" <<'PYCHK'
import os, sys
p = sys.argv[1]
if os.path.getsize(p) < 1000:
    sys.exit(1)
with open(p, "rb") as f:
    magic = f.read(4)
sys.exit(0 if magic == b"\\xd0\\x0d\\xfe\\xed" else 1)
PYCHK
    then
      install -m 644 "$TMP_DTB" "$OVERLAYS_DIR/tft35a.dtbo"
      OVERLAY_NAME="tft35a"
      OVERLAY_LINE="dtoverlay=tft35a:rotate=$ROTATE"
      echo "Zainstalowano zweryfikowana nakladke: $OVERLAYS_DIR/tft35a.dtbo"
    else
      echo "UWAGA: Pobrany plik tft35a-overlay.dtb nie ma poprawnego naglowka FDT — pomijam."
    fi
  else
    echo "UWAGA: Brak polaczenia z GitHub (tryb offline) — sprawdzam nakladki lokalne."
  fi
  rm -f "$TMP_DTB"
fi

if [ -z "$OVERLAY_LINE" ]; then
  for ov in waveshare35a waveshare35b-v2 waveshare35b mhs35 piscreen; do
    if [ -f "$OVERLAYS_DIR/$ov.dtbo" ]; then
      OVERLAY_NAME="$ov"
      if [ "$ov" = "piscreen" ]; then
        OVERLAY_LINE="dtoverlay=piscreen,speed=16000000,rotate=$ROTATE"
      else
        OVERLAY_LINE="dtoverlay=$ov:rotate=$ROTATE"
      fi
      echo "Uzywam lokalnej nakladki: $ov.dtbo"
      break
    fi
  done
fi

if [ -z "$OVERLAY_LINE" ]; then
  OVERLAY_NAME="tft35a"
  OVERLAY_LINE="dtoverlay=tft35a:rotate=$ROTATE"
  echo "UWAGA: Nie znaleziono pliku tft35a.dtbo ani zgodnej nakladki w $OVERLAYS_DIR."
  echo "       Skopiuj recznie plik tft35a.dtbo do $OVERLAYS_DIR/ przed restartem."
fi

# Atomowa, idempotentna aktualizacja config.txt i cmdline.txt
PREV_CFG_HASH="$(sha256sum "$CONFIG_TXT" | awk '{print $1}')"
PREV_CMD_HASH=""
[ -f "$CMDLINE_TXT" ] && PREV_CMD_HASH="$(sha256sum "$CMDLINE_TXT" | awk '{print $1}')"

python3 - "$CONFIG_TXT" "$CMDLINE_TXT" "$OVERLAY_LINE" "$APP_CONFIG" "$ROTATE" "$FB_SWAP_XY" "$FB_INVERT_X" "$FB_INVERT_Y" <<'PYAPPLY'
import json
import os
import re
import sys

cfg_path, cmd_path, overlay_line, app_cfg_path, rotate_s, swap_s, invx_s, invy_s = sys.argv[1:9]
START = "# >>> ZSME LCD35-show START"
END = "# <<< ZSME LCD35-show END"

with open(cfg_path, "r", encoding="utf-8", errors="ignore") as f:
    raw_lines = f.read().splitlines()

out = []
skip = False
for line in raw_lines:
    s = line.strip()
    if s == START:
        skip = True
        continue
    if s == END:
        skip = False
        continue
    if skip:
        continue
    # Wylacz konflikujace KMS/FKMS i reczne duplikaty nakladek 3.5" SPI TFT
    if re.match(r"^dtoverlay\\s*=\\s*vc4-(f)?kms-v3d", s):
        out.append("# zsme-lcd35-disabled: " + line)
    elif re.match(r"^max_framebuffers\\s*=", s):
        out.append("# zsme-lcd35-disabled: " + line)
    elif re.match(r"^dtoverlay\\s*=\\s*(tft35a|waveshare35a|waveshare35b|waveshare35b-v2|mhs35|piscreen)\\b", s):
        continue
    elif re.match(r"^#?\\s*dtparam\\s*=\\s*spi\\s*=", s):
        continue
    else:
        out.append(line)

block = [
    "",
    START,
    "[all]",
    "dtparam=spi=on",
    "hdmi_force_hotplug=1",
    "hdmi_group=2",
    "hdmi_mode=1",
    "hdmi_mode=87",
    "hdmi_cvt 480 320 60 6 0 0 0",
    "hdmi_drive=2",
    overlay_line,
    END,
]

new_cfg = "\\n".join(out).rstrip("\\n") + "\\n" + "\\n".join(block) + "\\n"
with open(cfg_path, "w", encoding="utf-8") as f:
    f.write(new_cfg)

if os.path.exists(cmd_path):
    with open(cmd_path, "r", encoding="utf-8", errors="ignore") as f:
        cmd = " ".join(f.read().split())
    if "fbcon=map:10" not in cmd:
        cmd = cmd + " fbcon=map:10"
    if "fbcon=font:ProFont6x11" not in cmd:
        cmd = cmd + " fbcon=font:ProFont6x11"
    with open(cmd_path, "w", encoding="utf-8") as f:
        f.write(cmd.strip() + "\\n")

if os.path.exists(app_cfg_path):
    try:
        with open(app_cfg_path, "r", encoding="utf-8") as f:
            data = json.load(f)
        data["fbdev"] = "/dev/fb1"
        data["displayTarget"] = "lcd35_show"
        data["lcd35Rotation"] = int(rotate_s)
        data["fbSwapXy"] = (swap_s == "true")
        data["fbInvertX"] = (invx_s == "true")
        data["fbInvertY"] = (invy_s == "true")
        with open(app_cfg_path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2)
            f.write("\\n")
    except Exception as exc:
        print(f"UWAGA: Nie udalo sie zaktualizowac {app_cfg_path}: {exc}", file=sys.stderr)
PYAPPLY

NEW_CFG_HASH="$(sha256sum "$CONFIG_TXT" | awk '{print $1}')"
NEW_CMD_HASH=""
[ -f "$CMDLINE_TXT" ] && NEW_CMD_HASH="$(sha256sum "$CMDLINE_TXT" | awk '{print $1}')"

# Zapis kalibracji dotyku ADS7846 / XPT2046 dla Xorg (dziala zarowno z evdev jak i libinput)
if [ -f "$CAL_FILE" ] && [ ! -f "$CAL_FILE.zsme-bak" ] && ! grep -q "ZSME LCD35-show" "$CAL_FILE" 2>/dev/null; then
  cp -a "$CAL_FILE" "$CAL_FILE.zsme-bak"
fi

{
  printf '# ZSME LCD35-show (%s st.)\\n' "$ROTATE"
  printf 'Section "InputClass"\\n'
  printf '    Identifier "calibration"\\n'
  printf '    MatchProduct "ADS7846 Touchscreen"\\n'
  printf '    MatchIsTouchscreen "on"\\n'
  printf '    Option "TransformationMatrix" "%s"\\n' "$TOUCH_MATRIX"
  printf 'EndSection\\n'
} > "$CAL_FILE"

# Konfiguracja X11 fbdev na /dev/fb1 (LCD35-show)
for fbt in /usr/share/X11/xorg.conf.d/99-fbturbo.conf /etc/X11/xorg.conf.d/99-fbturbo.conf; do
  if [ -f "$fbt" ]; then
    mv "$fbt" "$fbt.zsme-bak" || true
  fi
done

cat > /etc/X11/Xwrapper.config <<'XWEOF'
allowed_users=anybody
needs_root_rights=yes
XWEOF

cat > "$FBDEV_CONF" <<'XORGEOF'
Section "Device"
    Identifier "ZSME LCD35-show TFT"
    Driver "fbdev"
    Option "fbdev" "/dev/fb1"
EndSection

Section "Monitor"
    Identifier "ZSME LCD35 Monitor"
EndSection

Section "Screen"
    Identifier "ZSME LCD35 Screen"
    Device "ZSME LCD35-show TFT"
    Monitor "ZSME LCD35 Monitor"
EndSection

Section "ServerLayout"
    Identifier "ZSME Layout"
    Screen 0 "ZSME LCD35 Screen" 0 0
EndSection

Section "ServerFlags"
    Option "AutoAddGPU" "off"
EndSection
XORGEOF

{
  printf 'LCD35_OVERLAY=%q\\n' "$OVERLAY_NAME"
  printf 'LCD35_ROTATE=%q\\n' "$ROTATE"
  printf 'LCD35_TOUCH_MATRIX=%q\\n' "$TOUCH_MATRIX"
  printf 'LCD35_FB_SWAP_XY=%q\\n' "$FB_SWAP_XY"
  printf 'LCD35_FB_INVERT_X=%q\\n' "$FB_INVERT_X"
  printf 'LCD35_FB_INVERT_Y=%q\\n' "$FB_INVERT_Y"
} > "$STATE_FILE"

if [ "$MODE" = "install" ] && [ -z "\${ZSME_SKIP_LCD35_APT:-}" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    if ! dpkg -s xserver-xorg-video-fbdev >/dev/null 2>&1 || ! dpkg -s xserver-xorg-input-evdev >/dev/null 2>&1 || ! dpkg -s xserver-xorg-legacy >/dev/null 2>&1; then
      echo "Instalacja pakietow X11 fbdev/evdev/legacy dla LCD35-show..."
      apt-get update && apt-get install -y --no-install-recommends xserver-xorg-video-fbdev xserver-xorg-input-evdev xserver-xorg-legacy || true
    fi
  fi
fi

# Wlasna komenda systemowa do pozniejszej zmiany obrotu lub powrotu na HDMI
if [ "$0" != "/usr/local/bin/zsme-lcd35-show" ] && [ -f "$0" ]; then
  cp -f "$0" /usr/local/bin/zsme-lcd35-show || true
  chmod +x /usr/local/bin/zsme-lcd35-show || true
fi

REBOOT_REQ="0"
if [ "$PREV_CFG_HASH" != "$NEW_CFG_HASH" ] || [ "$PREV_CMD_HASH" != "$NEW_CMD_HASH" ]; then
  REBOOT_REQ="1"
fi

echo ""
echo "Zakonczono konfiguracje sterownika LCD35-show!"
echo " - Nakladka: $OVERLAY_LINE"
echo " - Dotyk (TransformationMatrix): $TOUCH_MATRIX"
echo " - Framebuffer X11: /dev/fb1 ($FBDEV_CONF)"
echo " - Zmiana obrotu w przyszlosci: sudo zsme-lcd35-show 0|90|180|270"
echo " - Powrot na HDMI:               sudo zsme-lcd35-show hdmi"

if [ -z "\${ZSME_SKIP_LCD35_APT:-}" ]; then
  if [ -f /etc/systemd/system/zsme-alarm-kiosk.service ]; then
    systemctl enable zsme-alarm-kiosk.service 2>/dev/null || true
    if [ "$REBOOT_REQ" = "0" ]; then
      echo "Uruchamiam / restartuje usluge zsme-alarm-kiosk.service..."
      systemctl restart zsme-alarm-kiosk.service || true
    else
      echo "Usluga zsme-alarm-kiosk.service jest wlaczona — uruchomi panel automatycznie po restarcie."
    fi
  else
    echo ""
    echo "UWAGA: Zainstalowano sam sterownik LCD35-show (ekran pokaze konsole/logowanie tty1)."
    echo "       Aby uruchomic panel przyciskow alarmowych, uruchom teraz: install_rpi_alarm.sh"
  fi
fi

if [ "$REBOOT_REQ" = "1" ]; then
  echo "ZSME_LCD35_REBOOT_REQUIRED=1"
  echo ""
  echo "WAZNE: Zmieniono pliki startowe ($CONFIG_TXT / $CMDLINE_TXT)."
  echo "       Aby uruchomic sterownik LCD35-show, wykonaj teraz: sudo reboot"
fi
`;
}

export function buildRpiInstallScript(
  defaultControllerUrl: string,
  defaultToken: string,
  options?: RpiScriptOptions
): string {
  const safeUrl = (defaultControllerUrl || 'http://192.168.1.10:3000').replace(/'/g, "'\\''");
  const safeTok = (defaultToken || '').replace(/'/g, "'\\''");
  const displayTarget = options?.displayTarget || 'auto';
  const lcd35Rotation = normalizeLcd35Rotation(options?.lcd35Rotation);
  const renderBackend = options?.renderBackend || 'x11';
  const hardwareModel = options?.hardwareModel || 'auto';

  return `#!/usr/bin/env bash
set -euo pipefail

# Instalator panelu alarmowego ZSMEBellController dla Raspberry Pi 1 B+ / 2 / 3 / 4 (Debian / RPi OS)
# Obsluguje wyswietlacze HDMI/DSI (/dev/fb0), GPIO/SPI TFT (/dev/fb1) oraz sterownik LCD35-show
# Zawiera specjalny lekki profil dla Raspberry Pi 1 Model B+ (armv6l, 512 MB RAM, bez Openbox)
# Uruchom jako root lub z sudo: sudo bash install_rpi_alarm.sh

APP_DIR="/opt/zsme-alarm-panel"
CONTROLLER_URL="\${1:-${safeUrl}}"
ALARM_TOKEN="\${2:-${safeTok}}"
PANEL_NAME="\${3:-Panel Dotykowy RPi}"
DISPLAY_TARGET="\${4:-${displayTarget}}"   # auto | gpio_fb1 | hdmi_fb0 | lcd35_show
RENDER_BACKEND="\${5:-${renderBackend}}"   # x11 | fbdev
HARDWARE_MODEL="\${6:-${hardwareModel}}"   # auto | rpi1_bplus | rpi2_plus
LCD35_ROTATE="\${7:-${lcd35Rotation}}"     # 0 | 90 | 180 | 270
KIOSK_USER="\${SUDO_USER:-pi}"

if [ "$(id -u)" -ne 0 ]; then
  echo "Uruchom ten skrypt z uprawnieniami root: sudo bash $0"
  exit 1
fi

if ! id "$KIOSK_USER" >/dev/null 2>&1; then
  KIOSK_USER="root"
fi
KIOSK_GROUP="$(id -gn "$KIOSK_USER")"
if [ "$KIOSK_USER" = "root" ]; then
  USER_HOME="/root"
else
  USER_HOME="$(getent passwd "$KIOSK_USER" | cut -d: -f6 || true)"
  [ -n "$USER_HOME" ] || USER_HOME="/home/$KIOSK_USER"
fi

# Auto-detekcja Raspberry Pi 1 Model B+ (armv6l, 512 MB RAM)
CPU_ARCH="$(uname -m 2>/dev/null || echo 'unknown')"
BOARD_MODEL="$(tr -d '\\0' </proc/device-tree/model 2>/dev/null || echo 'nieznany')"
LITE_MODE="false"
USE_OPENBOX="1"
if [ "$HARDWARE_MODEL" = "rpi1_bplus" ]; then
  LITE_MODE="true"
  USE_OPENBOX="0"
elif [ "$HARDWARE_MODEL" = "auto" ]; then
  if [ "$CPU_ARCH" = "armv6l" ] || echo "$BOARD_MODEL" | grep -qiE 'Model B Plus|Model B\\+|Zero'; then
    HARDWARE_MODEL="rpi1_bplus"
    LITE_MODE="true"
    USE_OPENBOX="0"
  else
    HARDWARE_MODEL="rpi2_plus"
  fi
fi

echo "Model plytki: $BOARD_MODEL ($CPU_ARCH) -> profil=$HARDWARE_MODEL (liteMode=$LITE_MODE)"
echo "Uzytkownik kiosku: $KIOSK_USER:$KIOSK_GROUP (HOME=$USER_HOME)"

echo "=== [1/5] Wykrywanie wyswietlacza Raspberry Pi (HDMI vs GPIO SPI /dev/fb1) ==="
FB_DEV="/dev/fb0"
FB_SWAP_XY="false"
FB_INVERT_X="false"
FB_INVERT_Y="false"
case "$LCD35_ROTATE" in
  0|90|180|270) ;;
  *) LCD35_ROTATE="90" ;;
esac

if [ "$DISPLAY_TARGET" = "lcd35_show" ]; then
  FB_DEV="/dev/fb1"
  case "$LCD35_ROTATE" in
    0)   FB_SWAP_XY="false"; FB_INVERT_X="false"; FB_INVERT_Y="false" ;;
    180) FB_SWAP_XY="false"; FB_INVERT_X="true";  FB_INVERT_Y="true"  ;;
    270) FB_SWAP_XY="true";  FB_INVERT_X="false"; FB_INVERT_Y="true"  ;;
    *)   FB_SWAP_XY="true";  FB_INVERT_X="true";  FB_INVERT_Y="false" ;;
  esac
elif [ "$DISPLAY_TARGET" = "gpio_fb1" ]; then
  if [ -e /dev/fb1 ]; then
    FB_DEV="/dev/fb1"
  elif grep -qiE 'ili|fbtft|piscreen|waveshare|tft' /sys/class/graphics/fb0/name 2>/dev/null; then
    FB_DEV="/dev/fb0"
  else
    FB_DEV="/dev/fb1"
    echo "UWAGA: Wybrano ekran GPIO (/dev/fb1), ale /dev/fb1 jeszcze nie zostal utworzony przez jadro."
    echo "       Sprawdz w /boot/firmware/config.txt (lub /boot/config.txt) nakladke SPI TFT (dtoverlay=...) i zrestartuj RPi."
  fi
elif [ "$DISPLAY_TARGET" = "hdmi_fb0" ]; then
  FB_DEV="/dev/fb0"
else
  if [ -e /dev/fb1 ]; then
    FB_DEV="/dev/fb1"
  else
    FB_DEV="/dev/fb0"
  fi
fi

echo "Wybrany tryb wyswietlania: target=$DISPLAY_TARGET, backend=$RENDER_BACKEND, framebuffer=$FB_DEV"
for fb in /sys/class/graphics/fb*; do
  [ -d "$fb" ] || continue
  echo " - $(basename "$fb"): $(cat "$fb/name" 2>/dev/null || echo '?') ($(cat "$fb/virtual_size" 2>/dev/null || echo '?'))"
done

echo "=== [2/5] Aktualizacja pakietow i instalacja sterownikow ekranu ($RENDER_BACKEND / $HARDWARE_MODEL) ==="
apt-get update
apt-get install -y --no-install-recommends python3 curl fonts-dejavu-core

if [ "$RENDER_BACKEND" = "fbdev" ]; then
  apt-get install -y --no-install-recommends python3-pil python3-evdev
else
  if [ "$LITE_MODE" = "true" ]; then
    echo "Tryb lekki Raspberry Pi 1 B+: instalacja minimalnego X11 bez Openbox (szybszy start i mniej RAM)..."
    apt-get install -y --no-install-recommends python3-tk xserver-xorg-core xserver-xorg-legacy xinit x11-xserver-utils \\
      xserver-xorg-video-fbdev xserver-xorg-input-evdev xserver-xorg-input-libinput
  else
    apt-get install -y python3-tk unclutter xserver-xorg xserver-xorg-legacy xinit openbox x11-xserver-utils \\
      xserver-xorg-video-fbdev xserver-xorg-input-libinput
    apt-get install -y xserver-xorg-input-evdev python3-pil python3-evdev || true
  fi
fi

echo "=== [3/5] Zapisywanie konfiguracji i aplikacji w $APP_DIR ==="
mkdir -p "$APP_DIR"

cat > "$APP_DIR/config.json" <<EOF
{
  "controllerUrl": "$CONTROLLER_URL",
  "token": "$ALARM_TOKEN",
  "sourceName": "$PANEL_NAME",
  "fbdev": "$FB_DEV",
  "displayTarget": "$DISPLAY_TARGET",
  "renderBackend": "$RENDER_BACKEND",
  "hardwareModel": "$HARDWARE_MODEL",
  "liteMode": $LITE_MODE,
  "lcd35Rotation": $LCD35_ROTATE,
  "fbSwapXy": $FB_SWAP_XY,
  "fbInvertX": $FB_INVERT_X,
  "fbInvertY": $FB_INVERT_Y
}
EOF
chmod 640 "$APP_DIR/config.json"
chown -R "$KIOSK_USER:$KIOSK_GROUP" "$APP_DIR" || true

cat > "$APP_DIR/rpi_alarm_panel.py" <<'PYEOF'
${buildRpiPythonApp(defaultControllerUrl, defaultToken, options)}
PYEOF
chmod +x "$APP_DIR/rpi_alarm_panel.py"

LOG_FILE="/var/log/zsme-alarm-panel.log"
touch "$LOG_FILE"
chown "$KIOSK_USER:$KIOSK_GROUP" "$LOG_FILE" || true
chmod 664 "$LOG_FILE" || true

LITE_FLAG=""
if [ "$LITE_MODE" = "true" ]; then
  LITE_FLAG="--lite"
fi

if [ "$RENDER_BACKEND" = "fbdev" ]; then
  {
    printf '#!/usr/bin/env bash\\n'
    printf 'FB_DEV=%q\\n' "$FB_DEV"
    printf 'LITE_FLAG=%q\\n' "$LITE_FLAG"
    cat <<'BINEOF'
if [ -n "$LITE_FLAG" ]; then
  exec python3 -u /opt/zsme-alarm-panel/rpi_alarm_panel.py --fbdev "$FB_DEV" "$LITE_FLAG" "$@"
else
  exec python3 -u /opt/zsme-alarm-panel/rpi_alarm_panel.py --fbdev "$FB_DEV" "$@"
fi
BINEOF
  } > /usr/local/bin/zsme-alarm-panel
else
  if ! python3 -c "import tkinter" >/dev/null 2>&1; then
    echo "BLAD: Pakiet python3-tk nie dziala poprawnie. Ponawiam instalacje python3-tk..."
    apt-get install -y --reinstall python3-tk
  fi
  {
    printf '#!/usr/bin/env bash\\n'
    printf 'export FRAMEBUFFER=%q\\n' "$FB_DEV"
    printf 'LITE_FLAG=%q\\n' "$LITE_FLAG"
    cat <<'BINEOF'
export DISPLAY="\${DISPLAY:-:0}"
if [ -n "$LITE_FLAG" ]; then
  exec python3 -u /opt/zsme-alarm-panel/rpi_alarm_panel.py "$LITE_FLAG" "$@"
else
  exec python3 -u /opt/zsme-alarm-panel/rpi_alarm_panel.py "$@"
fi
BINEOF
  } > /usr/local/bin/zsme-alarm-panel
fi
chmod +x /usr/local/bin/zsme-alarm-panel

{
  printf '#!/usr/bin/env bash\\n'
  printf 'export FRAMEBUFFER=%q\\n' "$FB_DEV"
  printf 'HARDWARE_MODEL=%q\\n' "$HARDWARE_MODEL"
  printf 'LITE_MODE=%q\\n' "$LITE_MODE"
  printf 'USE_OPENBOX=%q\\n' "$USE_OPENBOX"
  cat <<'XSEOF'
set +e
LOG_FILE="/var/log/zsme-alarm-panel.log"
if ! (touch "$LOG_FILE" 2>/dev/null && [ -w "$LOG_FILE" ]); then
  LOG_FILE="/tmp/zsme-alarm-panel.log"
fi
exec >>"$LOG_FILE" 2>&1
export DISPLAY="\${DISPLAY:-:0}"
echo "=== [$(date '+%Y-%m-%d %H:%M:%S')] Start sesji X11 (model=$HARDWARE_MODEL, lite=$LITE_MODE, DISPLAY=$DISPLAY, USER=$(whoami), HOME=$HOME, FB=$FRAMEBUFFER) ==="

if command -v xset >/dev/null 2>&1; then
  xset s off || true
  xset -dpms || true
  xset s noblank || true
fi

if [ "$USE_OPENBOX" = "1" ]; then
  if command -v unclutter >/dev/null 2>&1; then
    unclutter -idle 0.5 -root &
  fi
  if command -v openbox >/dev/null 2>&1; then
    openbox &
    sleep 1
  fi
fi

while true; do
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] Uruchamianie zsme-alarm-panel ($HARDWARE_MODEL)..."
  /usr/local/bin/zsme-alarm-panel
  RC=$?
  echo "[$(date '+%Y-%m-%d %H:%M:%S')] zsme-alarm-panel zakonczyl sie (kod=$RC) — restart za 2s"
  sleep 2
done
XSEOF
} > /usr/local/bin/zsme-alarm-xsession
chmod +x /usr/local/bin/zsme-alarm-xsession

echo "=== [4/5] Konfiguracja X11 dla ekranow GPIO (/dev/fb1) i uprawnien systemd ==="
if [ "$KIOSK_USER" != "root" ]; then
  for grp in video input tty render; do
    if getent group "$grp" >/dev/null 2>&1; then
      usermod -aG "$grp" "$KIOSK_USER" || true
    fi
  done
fi

mkdir -p /etc/X11 /etc/X11/xorg.conf.d
cat > /etc/X11/Xwrapper.config <<'XWEOF'
allowed_users=anybody
needs_root_rights=yes
XWEOF

# Zainstaluj narzedzie sterownika LCD35-show (zawsze dostepne jako sudo zsme-lcd35-show)
cat > /usr/local/bin/zsme-lcd35-show <<'LCD35EOF'
${buildLcd35DriverScript({ defaultRotate: lcd35Rotation })}
LCD35EOF
chmod +x /usr/local/bin/zsme-lcd35-show

LCD35_REBOOT_NEEDED="0"
if [ "$DISPLAY_TARGET" = "lcd35_show" ]; then
  echo "Stosowanie sterownika LCD35-show (obrot=\${LCD35_ROTATE} st.)..."
  LCD35_OUT="$(ZSME_SKIP_LCD35_APT=1 /usr/local/bin/zsme-lcd35-show install "$LCD35_ROTATE" 2>&1 || true)"
  echo "$LCD35_OUT"
  if echo "$LCD35_OUT" | grep -q "ZSME_LCD35_REBOOT_REQUIRED=1"; then
    LCD35_REBOOT_NEEDED="1"
  fi
elif [ "$FB_DEV" = "/dev/fb1" ]; then
  # Przekieruj X11 na ekran GPIO (/dev/fb1) zamiast pustego portu HDMI (/dev/fb0)
  for fbt in /usr/share/X11/xorg.conf.d/99-fbturbo.conf /etc/X11/xorg.conf.d/99-fbturbo.conf; do
    if [ -f "$fbt" ]; then
      mv "$fbt" "$fbt.zsme-bak" || true
    fi
  done

  cat > /etc/X11/xorg.conf.d/99-zsme-fbdev.conf <<'XORGEOF'
Section "Device"
    Identifier "ZSME GPIO TFT"
    Driver "fbdev"
    Option "fbdev" "/dev/fb1"
EndSection

Section "Monitor"
    Identifier "ZSME GPIO Monitor"
EndSection

Section "Screen"
    Identifier "ZSME GPIO Screen"
    Device "ZSME GPIO TFT"
    Monitor "ZSME GPIO Monitor"
EndSection

Section "ServerLayout"
    Identifier "ZSME Layout"
    Screen 0 "ZSME GPIO Screen" 0 0
EndSection

Section "ServerFlags"
    Option "AutoAddGPU" "off"
EndSection
XORGEOF
else
  rm -f /etc/X11/xorg.conf.d/99-zsme-fbdev.conf
  for fbt in /usr/share/X11/xorg.conf.d/99-fbturbo.conf.zsme-bak /etc/X11/xorg.conf.d/99-fbturbo.conf.zsme-bak; do
    if [ -f "$fbt" ]; then
      mv "$fbt" "\${fbt%.zsme-bak}" || true
    fi
  done
fi

echo "=== [5/5] Konfiguracja autostartu systemd i narzedzia diagnostycznego ==="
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

# Skrypt przygotowujacy VT7 (ukrywa konsole logowania tty1 na LCD /dev/fb1)
cat > /usr/local/bin/zsme-alarm-pre <<'PREEOF'
#!/usr/bin/env bash
set +e
if command -v chvt >/dev/null 2>&1; then
  chvt 7 2>/dev/null || true
fi
if [ -w /sys/class/graphics/fbcon/cursor_blink ]; then
  echo 0 > /sys/class/graphics/fbcon/cursor_blink 2>/dev/null || true
fi
for tty_dev in /dev/tty1 /dev/tty7; do
  if [ -w "$tty_dev" ]; then
    printf '\\033[?25l' > "$tty_dev" 2>/dev/null || true
  fi
done
exit 0
PREEOF
chmod +x /usr/local/bin/zsme-alarm-pre

# Bezpieczny dobor uzytkownika X11: bez xserver-xorg-legacy non-root nie moze otworzyc /dev/tty7
SERVICE_USER="$KIOSK_USER"
SERVICE_GROUP="$KIOSK_GROUP"
SERVICE_HOME="$USER_HOME"
if [ "$RENDER_BACKEND" = "x11" ] && [ ! -e /usr/lib/xorg/Xorg.wrap ] && [ "$KIOSK_USER" != "root" ]; then
  echo "UWAGA: Brak /usr/lib/xorg/Xorg.wrap — uruchamiam X11 kiosk jako root (dostep do /dev/tty7 i /dev/fb1)."
  SERVICE_USER="root"
  SERVICE_GROUP="root"
  SERVICE_HOME="/root"
fi

if [ "$RENDER_BACKEND" = "fbdev" ]; then
  cat > /etc/systemd/system/zsme-alarm-kiosk.service <<SVCEOF
[Unit]
Description=ZSMEBellController RPi Touch Alarm Panel (Direct Framebuffer)
After=network.target systemd-user-sessions.service
Wants=network-online.target
Conflicts=getty@tty7.service

[Service]
User=root
Environment=ZSME_FBDEV=$FB_DEV
ExecStartPre=+-/usr/local/bin/zsme-alarm-pre
ExecStart=/usr/local/bin/zsme-alarm-panel
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
SVCEOF
else
  cat > /etc/systemd/system/zsme-alarm-kiosk.service <<SVCEOF
[Unit]
Description=ZSMEBellController RPi Touch Alarm Panel (X11 Kiosk)
After=network.target systemd-user-sessions.service
Wants=network-online.target
Conflicts=getty@tty7.service

[Service]
User=$SERVICE_USER
Group=$SERVICE_GROUP
Environment=HOME=$SERVICE_HOME
Environment=DISPLAY=:0
Environment=FRAMEBUFFER=$FB_DEV
ExecStartPre=+-/usr/local/bin/zsme-alarm-pre
ExecStart=/usr/bin/xinit /usr/local/bin/zsme-alarm-xsession -- :0 vt7 -nolisten tcp -nocursor
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
SVCEOF
fi

if [ -d "$USER_HOME" ]; then
  mkdir -p "$USER_HOME/.config/openbox"
  cat > "$USER_HOME/.config/openbox/autostart" <<OBEOF
#!/bin/sh
export FRAMEBUFFER="$FB_DEV"
xset s off 2>/dev/null || true
xset -dpms 2>/dev/null || true
xset s noblank 2>/dev/null || true
command -v unclutter >/dev/null 2>&1 && unclutter -idle 0.5 -root &
/usr/local/bin/zsme-alarm-panel >>/var/log/zsme-alarm-panel.log 2>&1 &
OBEOF
  chmod +x "$USER_HOME/.config/openbox/autostart"
  chown -R "$KIOSK_USER:$KIOSK_GROUP" "$USER_HOME/.config" || true
fi

cat > /usr/local/bin/zsme-alarm-diagnose <<'DIAGEOF'
#!/usr/bin/env bash
echo "=== ZSMEBellController RPi (1 B+ / 2 / 3 / 4) Diagnostyka Ekranu ==="
echo "Model sprzetu: $(tr -d '\\0' </proc/device-tree/model 2>/dev/null || echo 'nieznany') ($(uname -m))"
echo "Pamiec RAM:"
free -h 2>/dev/null | head -n 2 || true
echo ""
echo "Framebuffer devices:"
ls -l /dev/fb* 2>/dev/null || echo "Brak /dev/fb*"
for fb in /sys/class/graphics/fb*; do
  [ -d "$fb" ] || continue
  echo "  $(basename "$fb"): name=$(cat "$fb/name" 2>/dev/null) size=$(cat "$fb/virtual_size" 2>/dev/null) bpp=$(cat "$fb/bits_per_pixel" 2>/dev/null)"
done
echo ""
echo "Test Python3 + Tkinter:"
python3 -c "import tkinter; print('TK_OK, version=', tkinter.TkVersion)" 2>&1 || true
echo ""
echo "Stan sterownika LCD35-show:"
if [ -f /etc/zsme-lcd35.conf ]; then
  cat /etc/zsme-lcd35.conf
else
  echo "Nie skonfigurowano przez zsme-lcd35-show"
fi
echo "Aktywne nakladki LCD w config.txt:"
grep -iE 'dtoverlay=(tft35a|waveshare35a|piscreen|vc4-)' /boot/firmware/config.txt /boot/config.txt 2>/dev/null || echo "Brak wpisow"
echo ""
echo "Aktywne procesy X11 / panelu:"
ps aux | grep -E 'Xorg|xinit|openbox|zsme|rpi_alarm' | grep -v grep || echo "Brak uruchomionych procesow!"
echo ""
echo "Urzadzenia dotykowe:"
grep -B2 -A4 -iE 'touch|ads7846|xpt2046|goodix|ft5' /proc/bus/input/devices 2>/dev/null || echo "Nie znaleziono w /proc/bus/input/devices"
echo ""
echo "Log panelu (/var/log/zsme-alarm-panel.log):"
tail -n 30 /var/log/zsme-alarm-panel.log 2>/dev/null || echo "Brak pliku logu."
echo ""
echo "Status uslugi zsme-alarm-kiosk (enabled=$(systemctl is-enabled zsme-alarm-kiosk.service 2>/dev/null || echo 'brak'), fgconsole=$(fgconsole 2>/dev/null || echo '?')):"
systemctl status zsme-alarm-kiosk.service --no-pager -n 15 2>/dev/null || true
echo "LightDM: active=$(systemctl is-active lightdm 2>/dev/null || echo 'nie'), enabled=$(systemctl is-enabled lightdm 2>/dev/null || echo 'nie')"
echo ""
echo "Ostatnie bledy Xorg:"
grep -iE '(EE|WW|fbdev|fbturbo|Screen|evdev|libinput)' /var/log/Xorg.0.log 2>/dev/null | tail -n 20 || true
DIAGEOF
chmod +x /usr/local/bin/zsme-alarm-diagnose

systemctl daemon-reload
systemctl enable zsme-alarm-kiosk.service || true

if systemctl is-active --quiet lightdm 2>/dev/null && [ "$RENDER_BACKEND" = "x11" ]; then
  echo "UWAGA: Wykryto aktywny LightDM na :0 (moze blokowac kiosk X11!)."
  echo "       Aby wylaczyc LightDM i oddac ekran panelowi alarmowemu:"
  echo "       sudo systemctl disable --now lightdm && sudo systemctl restart zsme-alarm-kiosk.service"
fi

if [ "$LCD35_REBOOT_NEEDED" = "1" ]; then
  echo ""
  echo "Usluga zsme-alarm-kiosk.service zostala WLACZONA i wystartuje automatycznie po restarcie."
elif [ -e "$FB_DEV" ]; then
  echo "Uruchamiam / restartuje usluge zsme-alarm-kiosk.service..."
  systemctl restart zsme-alarm-kiosk.service || true
  sleep 2
  KIOSK_STATE="$(systemctl is-active zsme-alarm-kiosk.service 2>/dev/null || echo 'unknown')"
  echo "Aktualny stan uslugi zsme-alarm-kiosk.service: $KIOSK_STATE"
  if [ "$KIOSK_STATE" != "active" ]; then
    echo "UWAGA: Usluga nie jest aktywna — sprawdz ponizszy log i uruchom: sudo zsme-alarm-diagnose"
    tail -n 20 /var/log/zsme-alarm-panel.log 2>/dev/null || true
  fi
else
  echo "UWAGA: Urzadzenie $FB_DEV jeszcze nie istnieje — usluga zostala wlaczona i wystartuje po restarcie."
fi

echo ""
echo "Instalacja zakonczona pomyslnie! (framebuffer=$FB_DEV, display=$DISPLAY_TARGET, rotate=\${LCD35_ROTATE}, backend=$RENDER_BACKEND, user=$SERVICE_USER, home=$SERVICE_HOME)"
echo " - Sterownik / obrot LCD35-show: sudo zsme-lcd35-show 0|90|180|270  (lub hdmi)"
echo " - Diagnostyka / log panelu:     sudo zsme-alarm-diagnose"
if [ "$LCD35_REBOOT_NEEDED" = "1" ]; then
  echo ""
  echo "WAZNE: Sterownik LCD35-show zaktualizowal pliki startowe — wykonaj restart: sudo reboot"
fi
`;
}
