"""Exercise the platform accessibility API inside linux.sh's isolated session."""
from hashlib import sha256
import json
import os
from pathlib import Path
import sys
import time

import dbus


ACCESSIBLE = "org.a11y.atspi.Accessible"
VALUE = "org.a11y.atspi.Value"
PROPERTIES = "org.freedesktop.DBus.Properties"


def wait_for(description, check):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = check()
        if result:
            return result
        time.sleep(0.05)
    raise RuntimeError(f"Timed out waiting for {description}")


def main():
    pid = int(sys.argv[1])
    source = Path("source.png")
    key = sha256(source.read_bytes()).hexdigest()
    document = Path(os.environ["XDG_DATA_HOME"]) / "interferencenative" / f"{key}.json"
    if document.exists():
        raise RuntimeError("Run via linux.sh --accessibility with a fresh test profile")
    launcher = dbus.SessionBus().get_object("org.a11y.Bus", "/org/a11y/bus")
    bus = dbus.bus.BusConnection(launcher.GetAddress(dbus_interface="org.a11y.Bus"))
    root = bus.get_object("org.a11y.atspi.Registry", "/org/a11y/atspi/accessible/root")
    daemon = bus.get_object("org.freedesktop.DBus", "/org/freedesktop/DBus")

    def application():
        for service, path in root.GetChildren(dbus_interface=ACCESSIBLE):
            if daemon.GetConnectionUnixProcessID(service) == pid:
                return bus.get_object(service, path)

    def find(parent, label):
        for service, path in parent.GetChildren(dbus_interface=ACCESSIBLE):
            node = bus.get_object(service, path)
            if node.Get(ACCESSIBLE, "Name", dbus_interface=PROPERTIES) == label:
                return node
            match = find(node, label)
            if match:
                return match

    def action(label):
        node = wait_for(label, lambda: find(window, label))
        if not node.DoAction(0, dbus_interface="org.a11y.atspi.Action"):
            raise RuntimeError(f"Action refused by {label}")

    app = wait_for("Interference registration", application)
    window = wait_for("Interference window title", lambda: find(app, "Interference"))
    slider = wait_for("Exposure", lambda: find(window, "Exposure"))

    def exposure(expected):
        wait_for(
            f"Exposure {expected}",
            lambda: slider.Get(VALUE, "CurrentValue", dbus_interface=PROPERTIES) == expected,
        )

    exposure(0)
    slider.Set(VALUE, "CurrentValue", dbus.Double(1, variant_level=1), dbus_interface=PROPERTIES)
    exposure(1)
    action("Undo")
    exposure(0)
    action("Redo")
    exposure(1)
    action("Export")
    action("Save")
    wait_for("saved edits", document.is_file)
    if json.loads(document.read_bytes())["edits"]["tone"]["exposure"] != 1:
        raise RuntimeError("Saved exposure differs from the accessible slider value")
    print("AT-SPI Exposure, Undo, Redo and Save passed.")


if __name__ == "__main__":
    main()
