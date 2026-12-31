"""Simple Tkinter GUI simulator for the Beat Saber mod client.

Exercises the exact REST + WebSocket contract documented in API.md:
  - POST /api/rooms
  - WSS  /api/rooms/<KEY>/ws?role=mod&secret=<SECRET>
  - POST /api/rooms/<KEY>/settings
  - POST /api/rooms/<KEY>/requests/<ID>/move
  - POST /api/rooms/<KEY>/requests/<ID>/played
  - DELETE /api/rooms/<KEY>/requests/<ID>
  - DELETE /api/rooms/<KEY>/close

Requires Python 3.10+ and `websockets` (`pip install websockets`).
"""

from __future__ import annotations

import asyncio
import json
import queue
import threading
import tkinter as tk
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from datetime import datetime
from tkinter import messagebox, ttk

import websockets

DEFAULT_BASE_URL = "https://bsr.weegeeday.com"


def http_json(method: str, url: str, payload: dict | None = None, secret: str | None = None) -> dict:
    headers = {
        "Accept": "application/json",
        "User-Agent": "DBSRRequests-ModSimulator/1.0",
    }
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    if secret:
        headers["X-Room-Secret"] = secret

    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            raw = resp.read().decode("utf-8")
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            err = json.loads(raw)
            msg = err.get("error") or raw
        except json.JSONDecodeError:
            msg = raw or str(exc)
        raise RuntimeError(f"HTTP {exc.code}: {msg}") from exc


def to_ws_url(base_url: str, path: str) -> str:
    parsed = urllib.parse.urlparse(base_url.rstrip("/"))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    return f"{scheme}://{parsed.netloc}{path}"


class BsrSimulatorApp:
    def __init__(self, root: tk.Tk) -> None:
        self.root = root
        self.root.title("Beat Saber Requests — Mod Simulator")
        self.root.geometry("760x600")
        self.root.minsize(640, 480)
        self.root.configure(bg="#000000")

        self.events: queue.Queue[tuple[str, object]] = queue.Queue()
        self.room_key: str | None = None
        self.room_secret: str | None = None
        self.manage_url: str | None = None
        self.room_state: dict | None = None
        self.queue_items: list[dict] = []

        self.ws_thread: threading.Thread | None = None
        self.ws_stop = threading.Event()
        self.ws_connected = False

        self._build_style()
        self._build_ui()

        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        self.root.after(100, self._drain_events)

    def _build_style(self) -> None:
        style = ttk.Style()
        style.theme_use("clam")
        style.configure(".", background="#000000", foreground="#f5f5f5", fieldbackground="#0d0d0d")
        style.configure("TFrame", background="#000000")
        style.configure("Card.TFrame", background="#0b0b0b", relief="solid", borderwidth=1)
        style.configure("TLabel", background="#000000", foreground="#f5f5f5")
        style.configure("Card.TLabel", background="#0b0b0b", foreground="#f5f5f5")
        style.configure("Muted.TLabel", background="#0b0b0b", foreground="#9a9a9a")
        style.configure("Code.TLabel", background="#0b0b0b", foreground="#ffffff", font=("Consolas", 18, "bold"))
        style.configure("TButton", padding=(10, 6))

    def _build_ui(self) -> None:
        outer = ttk.Frame(self.root, padding=12)
        outer.pack(fill="both", expand=True)

        # Top connection bar
        top = ttk.Frame(outer, style="Card.TFrame", padding=10)
        top.pack(fill="x", pady=(0, 10))

        ttk.Label(top, text="Server URL:", style="Card.TLabel").grid(row=0, column=0, sticky="w")
        self.base_url_var = tk.StringVar(value=DEFAULT_BASE_URL)
        self.url_entry = ttk.Entry(top, textvariable=self.base_url_var, width=36)
        self.url_entry.grid(row=0, column=1, sticky="ew", padx=8)

        self.create_btn = ttk.Button(top, text="Create Room", command=self.create_room)
        self.create_btn.grid(row=0, column=2, padx=(0, 6))

        self.end_btn = ttk.Button(top, text="End Session", command=self.close_room, state="disabled")
        self.end_btn.grid(row=0, column=3)
        top.columnconfigure(1, weight=1)

        # Room info bar
        info = ttk.Frame(outer, style="Card.TFrame", padding=10)
        info.pack(fill="x", pady=(0, 10))

        ttk.Label(info, text="ROOM CODE", style="Muted.TLabel").grid(row=0, column=0, sticky="w")
        self.room_code_var = tk.StringVar(value="--------")
        ttk.Label(info, textvariable=self.room_code_var, style="Code.TLabel").grid(row=1, column=0, sticky="w")

        self.status_var = tk.StringVar(value="No room active")
        ttk.Label(info, textvariable=self.status_var, style="Muted.TLabel").grid(row=0, column=1, sticky="w", padx=16)

        btns = ttk.Frame(info, style="Card.TFrame")
        btns.grid(row=1, column=1, sticky="e")
        self.copy_btn = ttk.Button(btns, text="Copy Code", command=self.copy_code, state="disabled")
        self.copy_btn.pack(side="left", padx=(0, 6))
        self.manage_btn = ttk.Button(btns, text="Open /manage", command=self.open_manage, state="disabled")
        self.manage_btn.pack(side="left", padx=(0, 6))
        self.ws_btn = ttk.Button(btns, text="Disconnect WS", command=self.toggle_ws, state="disabled")
        self.ws_btn.pack(side="left")
        info.columnconfigure(1, weight=1)

        # Queue settings bar
        settings = ttk.Frame(outer, style="Card.TFrame", padding=10)
        settings.pack(fill="x", pady=(0, 10))

        self.toggle_open_btn = ttk.Button(settings, text="Close Queue", command=self.toggle_queue_open, state="disabled")
        self.toggle_open_btn.pack(side="left", padx=(0, 12))

        ttk.Label(settings, text="Cooldown (s):", style="Card.TLabel").pack(side="left")
        self.cooldown_var = tk.StringVar(value="0")
        ttk.Entry(settings, textvariable=self.cooldown_var, width=6).pack(side="left", padx=(4, 12))

        ttk.Label(settings, text="Max/user:", style="Card.TLabel").pack(side="left")
        self.max_user_var = tk.StringVar(value="0")
        ttk.Entry(settings, textvariable=self.max_user_var, width=6).pack(side="left", padx=(4, 12))

        self.save_limits_btn = ttk.Button(settings, text="Save Limits", command=self.save_limits, state="disabled")
        self.save_limits_btn.pack(side="left")

        # Installed mods sync bar
        mods_bar = ttk.Frame(outer, style="Card.TFrame", padding=10)
        mods_bar.pack(fill="x", pady=(0, 10))
        ttk.Label(mods_bar, text="Installed mods:", style="Card.TLabel").pack(side="left", padx=(0, 8))
        self.mod_noodle_var = tk.BooleanVar(value=True)
        self.mod_chroma_var = tk.BooleanVar(value=True)
        self.mod_me_var = tk.BooleanVar(value=True)
        self.mod_cinema_var = tk.BooleanVar(value=True)
        for text, var in (
            ("Noodle", self.mod_noodle_var),
            ("Chroma", self.mod_chroma_var),
            ("Mapping Ext", self.mod_me_var),
            ("Cinema", self.mod_cinema_var),
        ):
            ttk.Checkbutton(mods_bar, text=text, variable=var).pack(side="left", padx=(0, 8))
        self.sync_mods_btn = ttk.Button(mods_bar, text="Sync Mods", command=self.sync_mods, state="disabled")
        self.sync_mods_btn.pack(side="right")

        # Queue list
        q_frame = ttk.Frame(outer, style="Card.TFrame", padding=10)
        q_frame.pack(fill="both", expand=True, pady=(0, 10))

        header_row = ttk.Frame(q_frame, style="Card.TFrame")
        header_row.pack(fill="x", pady=(0, 6))
        ttk.Label(header_row, text="Live Queue", style="Card.TLabel").pack(side="left")
        self.q_count_var = tk.StringVar(value="0 queued")
        ttk.Label(header_row, textvariable=self.q_count_var, style="Muted.TLabel").pack(side="right")

        self.queue_listbox = tk.Listbox(
            q_frame,
            bg="#000000",
            fg="#f5f5f5",
            selectbackground="#5865f2",
            selectforeground="#ffffff",
            font=("Consolas", 10),
            activestyle="none",
            borderwidth=1,
            highlightthickness=0,
        )
        self.queue_listbox.pack(fill="both", expand=True, pady=(0, 8))

        q_actions = ttk.Frame(q_frame, style="Card.TFrame")
        q_actions.pack(fill="x")
        self.up_btn = ttk.Button(q_actions, text="Move Up", command=lambda: self.move_selected("up"), state="disabled")
        self.up_btn.pack(side="left", padx=(0, 6))
        self.down_btn = ttk.Button(q_actions, text="Move Down", command=lambda: self.move_selected("down"), state="disabled")
        self.down_btn.pack(side="left", padx=(0, 6))
        self.played_btn = ttk.Button(q_actions, text="Mark Played / Requeue", command=self.toggle_played_selected, state="disabled")
        self.played_btn.pack(side="left", padx=(0, 6))
        self.remove_btn = ttk.Button(q_actions, text="Remove", command=self.remove_selected, state="disabled")
        self.remove_btn.pack(side="left")

        # Event log
        log_frame = ttk.Frame(outer, style="Card.TFrame", padding=8)
        log_frame.pack(fill="x")
        ttk.Label(log_frame, text="Log", style="Muted.TLabel").pack(anchor="w")
        self.log_text = tk.Text(
            log_frame,
            height=6,
            bg="#000000",
            fg="#c8c8c8",
            font=("Consolas", 9),
            state="disabled",
            borderwidth=1,
            highlightthickness=0,
        )
        self.log_text.pack(fill="x")

    def log(self, message: str) -> None:
        ts = datetime.now().strftime("%H:%M:%S")
        self.events.put(("log", f"[{ts}] {message}"))

    def _append_log(self, line: str) -> None:
        self.log_text.configure(state="normal")
        self.log_text.insert("end", line + "\n")
        self.log_text.see("end")
        self.log_text.configure(state="disabled")

    def _run_bg(self, fn) -> None:
        threading.Thread(target=fn, daemon=True).start()

    def create_room(self) -> None:
        base_url = self.base_url_var.get().strip().rstrip("/")
        if not base_url:
            messagebox.showerror("Error", "Enter a server URL.")
            return

        self.create_btn.configure(state="disabled")
        self.log(f"POST {base_url}/api/rooms")

        def work() -> None:
            try:
                data = http_json("POST", f"{base_url}/api/rooms")
                self.events.put(("room_created", data))
            except Exception as exc:
                self.events.put(("error", str(exc)))
                self.events.put(("enable_create", None))

        self._run_bg(work)

    def _start_ws(self) -> None:
        if not self.room_key or not self.room_secret:
            return
        self._stop_ws()
        self.ws_stop.clear()

        base_url = self.base_url_var.get().strip().rstrip("/")
        query = urllib.parse.urlencode({"role": "mod", "secret": self.room_secret})
        url = to_ws_url(base_url, f"/api/rooms/{self.room_key}/ws?{query}")

        def runner() -> None:
            asyncio.run(self._ws_loop(url))

        self.ws_thread = threading.Thread(target=runner, daemon=True)
        self.ws_thread.start()

    def _stop_ws(self) -> None:
        self.ws_stop.set()
        self.ws_connected = False

    async def _ws_loop(self, url: str) -> None:
        self.log("Connecting mod WebSocket...")
        try:
            async with websockets.connect(
                url,
                user_agent_header="DBSRRequests-ModSimulator/1.0",
            ) as ws:
                self.events.put(("ws_status", True))
                self.log("Mod WebSocket connected.")
                ping_task = asyncio.create_task(self._ping_loop(ws))
                try:
                    while not self.ws_stop.is_set():
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.5)
                        except asyncio.TimeoutError:
                            continue
                        msg = json.loads(raw)
                        msg_type = msg.get("type")
                        if msg_type == "state" and "state" in msg:
                            self.events.put(("state", msg["state"]))
                        elif msg_type == "room_closed":
                            self.log(f"Room closed ({msg.get('reason')}).")
                            self.events.put(("room_closed", None))
                            break
                finally:
                    ping_task.cancel()
        except Exception as exc:
            if not self.ws_stop.is_set():
                self.log(f"WebSocket error: {exc}")
        finally:
            self.events.put(("ws_status", False))
            self.log("Mod WebSocket disconnected.")

    async def _ping_loop(self, ws) -> None:
        while not self.ws_stop.is_set():
            await asyncio.sleep(25)
            await ws.send("ping")

    def toggle_ws(self) -> None:
        if self.ws_connected:
            self._stop_ws()
        else:
            self._start_ws()

    def copy_code(self) -> None:
        if not self.room_key:
            return
        self.root.clipboard_clear()
        self.root.clipboard_append(self.room_key)
        self.log(f"Copied room code: {self.room_key}")

    def open_manage(self) -> None:
        if self.manage_url:
            webbrowser.open(self.manage_url)
            self.log(f"Opened {self.manage_url}")

    def toggle_queue_open(self) -> None:
        if not self.room_key or not self.room_secret or not self.room_state:
            return
        base_url = self.base_url_var.get().strip().rstrip("/")
        next_open = not bool(self.room_state.get("open"))

        def work() -> None:
            try:
                state = http_json(
                    "POST",
                    f"{base_url}/api/rooms/{self.room_key}/settings",
                    {"open": next_open},
                    self.room_secret,
                )
                self.events.put(("state", state))
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def save_limits(self) -> None:
        if not self.room_key or not self.room_secret:
            return
        try:
            cooldown = max(0, int(self.cooldown_var.get().strip() or "0"))
            max_user = max(0, int(self.max_user_var.get().strip() or "0"))
        except ValueError:
            messagebox.showerror("Error", "Cooldown and Max/user must be integers.")
            return

        base_url = self.base_url_var.get().strip().rstrip("/")

        def work() -> None:
            try:
                state = http_json(
                    "POST",
                    f"{base_url}/api/rooms/{self.room_key}/settings",
                    {"cooldownSeconds": cooldown, "maxPerUser": max_user},
                    self.room_secret,
                )
                self.events.put(("state", state))
                self.log(f"Saved limits: cooldown={cooldown}s, max/user={max_user}")
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def sync_mods(self) -> None:
        if not self.room_key or not self.room_secret:
            return
        base_url = self.base_url_var.get().strip().rstrip("/")
        mods = {
            "noodle": bool(self.mod_noodle_var.get()),
            "chroma": bool(self.mod_chroma_var.get()),
            "mappingExtensions": bool(self.mod_me_var.get()),
            "cinema": bool(self.mod_cinema_var.get()),
        }

        def work() -> None:
            try:
                state = http_json(
                    "POST",
                    f"{base_url}/api/rooms/{self.room_key}/settings",
                    {"mods": mods},
                    self.room_secret,
                )
                self.events.put(("state", state))
                self.log(f"Synced mods: {mods}")
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def _selected_item(self) -> dict | None:
        sel = self.queue_listbox.curselection()
        if not sel:
            return None
        idx = sel[0]
        if idx < 0 or idx >= len(self.queue_items):
            return None
        return self.queue_items[idx]

    def move_selected(self, direction: str) -> None:
        item = self._selected_item()
        if not item or not self.room_key or not self.room_secret:
            return
        base_url = self.base_url_var.get().strip().rstrip("/")

        def work() -> None:
            try:
                state = http_json(
                    "POST",
                    f"{base_url}/api/rooms/{self.room_key}/requests/{item['id']}/move",
                    {"direction": direction},
                    self.room_secret,
                )
                self.events.put(("state", state))
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def toggle_played_selected(self) -> None:
        item = self._selected_item()
        if not item or not self.room_key or not self.room_secret:
            return
        played = item.get("status") != "played"
        base_url = self.base_url_var.get().strip().rstrip("/")

        def work() -> None:
            try:
                state = http_json(
                    "POST",
                    f"{base_url}/api/rooms/{self.room_key}/requests/{item['id']}/played",
                    {"played": played},
                    self.room_secret,
                )
                self.events.put(("state", state))
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def remove_selected(self) -> None:
        item = self._selected_item()
        if not item or not self.room_key or not self.room_secret:
            return
        base_url = self.base_url_var.get().strip().rstrip("/")

        def work() -> None:
            try:
                state = http_json(
                    "DELETE",
                    f"{base_url}/api/rooms/{self.room_key}/requests/{item['id']}",
                    None,
                    self.room_secret,
                )
                self.events.put(("state", state))
            except Exception as exc:
                self.events.put(("error", str(exc)))

        self._run_bg(work)

    def close_room(self) -> None:
        if not self.room_key or not self.room_secret:
            return
        base_url = self.base_url_var.get().strip().rstrip("/")
        key, secret = self.room_key, self.room_secret
        self._stop_ws()

        def work() -> None:
            try:
                http_json("DELETE", f"{base_url}/api/rooms/{key}/close", None, secret)
                self.log(f"Closed room {key}.")
            except Exception as exc:
                self.events.put(("error", str(exc)))
            finally:
                self.events.put(("room_closed", None))

        self._run_bg(work)

    def _set_room_controls(self, enabled: bool) -> None:
        state = "normal" if enabled else "disabled"
        for btn in (
            self.end_btn,
            self.copy_btn,
            self.manage_btn,
            self.ws_btn,
            self.toggle_open_btn,
            self.save_limits_btn,
            self.sync_mods_btn,
            self.up_btn,
            self.down_btn,
            self.played_btn,
            self.remove_btn,
        ):
            btn.configure(state=state)

    def _render_state(self, state: dict) -> None:
        self.room_state = state
        is_open = bool(state.get("open"))
        ws_text = "WS connected" if self.ws_connected else "WS disconnected"
        q_text = "Queue OPEN" if is_open else "Queue CLOSED"
        self.status_var.set(f"{q_text} · {ws_text}")
        self.toggle_open_btn.configure(text="Close Queue" if is_open else "Open Queue")

        items = state.get("queue", [])
        queued = [i for i in items if i.get("status") == "queued"]
        played = [i for i in items if i.get("status") == "played"]
        self.queue_items = queued + played
        self.q_count_var.set(f"{len(queued)} queued · {len(played)} played")

        selected_id = None
        sel = self._selected_item()
        if sel:
            selected_id = sel.get("id")

        self.queue_listbox.delete(0, "end")
        new_sel_idx = None
        for idx, item in enumerate(self.queue_items):
            prefix = f"{idx + 1}." if item.get("status") == "queued" else "[PLAYED]"
            line = (
                f"{prefix:<8} !bsr {item.get('bsrKey', ''):<6} | "
                f"{item.get('title', '')} — {item.get('mapper', '')} "
                f"(by {item.get('requesterName', '')})"
            )
            self.queue_listbox.insert("end", line)
            if selected_id is not None and item.get("id") == selected_id:
                new_sel_idx = idx

        if new_sel_idx is not None:
            self.queue_listbox.selection_set(new_sel_idx)

    def _drain_events(self) -> None:
        while True:
            try:
                kind, payload = self.events.get_nowait()
            except queue.Empty:
                break

            if kind == "log":
                self._append_log(str(payload))
            elif kind == "error":
                self._append_log(f"ERROR: {payload}")
            elif kind == "enable_create":
                self.create_btn.configure(state="normal")
            elif kind == "room_created":
                data = payload
                self.room_key = data["key"]
                self.room_secret = data["secret"]
                self.manage_url = data["manageUrl"]
                self.room_code_var.set(self.room_key)
                self._set_room_controls(True)
                self.create_btn.configure(state="normal")
                self._append_log(f"Created room {self.room_key}")
                self._start_ws()
            elif kind == "ws_status":
                self.ws_connected = bool(payload)
                self.ws_btn.configure(text="Disconnect WS" if self.ws_connected else "Reconnect WS")
                if self.room_state:
                    self._render_state(self.room_state)
            elif kind == "state":
                self._render_state(payload)
            elif kind == "room_closed":
                self._stop_ws()
                self.room_key = None
                self.room_secret = None
                self.manage_url = None
                self.room_state = None
                self.queue_items = []
                self.room_code_var.set("--------")
                self.status_var.set("No room active")
                self.q_count_var.set("0 queued")
                self.queue_listbox.delete(0, "end")
                self._set_room_controls(False)
                self.create_btn.configure(state="normal")

        self.root.after(100, self._drain_events)

    def _on_close(self) -> None:
        self._stop_ws()
        self.root.destroy()


def main() -> None:
    root = tk.Tk()
    BsrSimulatorApp(root)
    root.mainloop()


if __name__ == "__main__":
    main()
