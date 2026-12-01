//! CI try for the speed plan's Task 3: a test that fails on the Linux leg only. Never merged.

#[test]
#[cfg(target_os = "linux")]
fn ci_try_fails_on_linux_only() {
    panic!("deliberate failure: a CI try that must turn the CI gate red, never merged");
}
