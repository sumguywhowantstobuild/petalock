// Release builds open no console window next to the app.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![deny(unsafe_code)]

fn main() {
    // First, before Tauri and the single-instance hand-off start: Windows makes and may send a crash report of this
    // process's memory unless told not to. This covers Petalock's own process only. A test keeps this the first
    // statement.
    petalock_desktop::stop_windows_error_reporting();
    petalock_desktop::run();
}
