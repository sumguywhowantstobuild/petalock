//! CI try for the speed plan's Task 3: a test that fails on the Windows leg only. Never merged.

#[test]
#[cfg(windows)]
fn ci_try_fails_on_windows_only() {
    panic!("deliberate failure: a CI try that must turn the CI gate red, never merged");
}
