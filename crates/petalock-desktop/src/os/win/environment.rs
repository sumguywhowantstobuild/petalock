//! WebView2's environment, made by Petalock instead of by wry. WebView2 sends its crash reports (minidumps, which can
//! hold what the window held) to Microsoft when the PC's diagnostic data setting allows it, unless the environment is
//! made with custom crash reporting on (`IsCustomCrashReportingEnabled`: "Windows won't send crash data to Microsoft
//! endpoint"). Neither Tauri nor wry 0.57.1 can set that, but Tauri takes an environment the app made
//! (`WebviewWindowBuilder::with_environment`), and then wry makes none of its own. So everything wry's own
//! `create_environment` (`wry-0.57.1/src/webview2/mod.rs`) set for this window is set here the same, plus that one
//! option. Part of `win`, the only module allowed `unsafe`.

use std::cell::RefCell;
use std::io;
use std::path::Path;
use std::ptr;
use std::rc::Rc;

use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_SCROLLBAR_STYLE_FLUENT_OVERLAY, CreateCoreWebView2EnvironmentWithOptions,
    ICoreWebView2Environment, ICoreWebView2Environment11, ICoreWebView2EnvironmentOptions,
};
use webview2_com::{CoreWebView2EnvironmentOptions, CreateCoreWebView2EnvironmentCompletedHandler};
use windows_core::{Interface, PCWSTR};
use windows_sys::Win32::Globalization::{
    GetUserDefaultUILanguage, LCIDToLocaleName, LOCALE_ALLOW_NEUTRAL_NAMES, MAX_LOCALE_NAME,
};
use windows_sys::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};

/// The browser arguments wry gave this window before Petalock made the environment: "no mini menu" (wry issue 535) and
/// no SmartScreen (Tauri issue 1345), and the autoplay policy. The autoplay switch is part of the old window's baseline,
/// kept as it was: wry's `autoplay` defaults to true (`wry-0.57.1/src/lib.rs:881`), wry adds the argument when it is
/// true (`wry-0.57.1/src/webview2/mod.rs:313-315`), and `tauri-runtime-wry` 2.12.3 never calls `with_autoplay`. No proxy
/// is set, so wry added none. An end-to-end test pins this exact string, so that no debugging or automation switch can
/// be added here.
pub const ADDITIONAL_BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// The options Petalock's WebView2 environment is made with: what wry set for this window (the arguments above, browser
/// extensions off, `language`, Fluent overlay scroll bars, and webview2-com's defaults for the rest), and custom crash
/// reporting on, so that WebView2 keeps its crash reports on the PC (in the user data folder, as before) and sends none
/// to Microsoft.
pub fn environment_options(language: &str) -> CoreWebView2EnvironmentOptions {
    let options = CoreWebView2EnvironmentOptions::default();
    // SAFETY: each setter writes to the options object's own field; the object is ours alone until it is handed to
    // WebView2, so nothing reads it meanwhile.
    unsafe {
        options.set_additional_browser_arguments(ADDITIONAL_BROWSER_ARGS.to_owned());
        options.set_are_browser_extensions_enabled(false);
        options.set_language(language.to_owned());
        options.set_scroll_bar_style(COREWEBVIEW2_SCROLLBAR_STYLE_FLUENT_OVERLAY);
        options.set_is_custom_crash_reporting_enabled(true);
    }
    options
}

/// The user's interface language as a locale name (`en-US`; a neutral one such as `fil` is allowed), as wry reads it
/// (`GetUserDefaultUILanguage`, then `LCIDToLocaleName`). Empty when Windows will not say, which WebView2 reads as "its
/// own default".
pub fn ui_language() -> String {
    let mut name = [0u16; MAX_LOCALE_NAME as usize];
    // SAFETY: takes no arguments.
    let language = unsafe { GetUserDefaultUILanguage() };
    // SAFETY: `name` is writable for the `MAX_LOCALE_NAME` units whose count is passed with it.
    let written = unsafe {
        LCIDToLocaleName(
            u32::from(language),
            name.as_mut_ptr(),
            MAX_LOCALE_NAME as i32,
            LOCALE_ALLOW_NEUTRAL_NAMES,
        )
    };
    match written {
        1.. => locale_name(&name),
        _ => String::new(),
    }
}

/// The name in a buffer Windows filled in: the units up to the first NUL.
fn locale_name(units: &[u16]) -> String {
    let end = units
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(units.len());
    String::from_utf16_lossy(&units[..end])
}

/// Makes WebView2's environment, with [`environment_options`] in the user's language and `user_data_folder` as the folder
/// it keeps its files in (it adds an `EBWebView` folder inside it). The folder is created first when it is not there,
/// as Tauri does before it hands one to wry.
///
/// Call it on the thread that builds the window (the main thread, in the setup hook): an environment belongs to the
/// thread's apartment, and waiting for WebView2's answer pumps that thread's messages, as wry's own does. The thread's
/// COM is started as wry starts it, and is left started (wry never undoes it either). An error says only that the
/// environment could not be made: never a path, and never Windows' words.
pub fn create_environment(user_data_folder: &Path) -> io::Result<ICoreWebView2Environment> {
    create_environment_with(user_data_folder, supports_custom_crash_reporting)
}

/// [`create_environment`] with the runtime's support probe behind a seam, so a test can drive the whole path with a probe
/// that reports no support and check that it answers an error and no environment. The real probe is
/// [`supports_custom_crash_reporting`]; the check on its answer is here, once, for every caller.
fn create_environment_with(
    user_data_folder: &Path,
    supports_crash_reporting: impl FnOnce(&ICoreWebView2Environment) -> bool,
) -> io::Result<ICoreWebView2Environment> {
    let folder = super::wide_path(user_data_folder)?;
    std::fs::create_dir_all(user_data_folder)?;
    // SAFETY: the reserved pointer is null and the flag is a valid `COINIT` value. Whatever it answers (started now,
    // started before, or another apartment kind) is left to the call below, which fails if WebView2 cannot work here.
    let _ = unsafe { CoInitializeEx(ptr::null(), COINIT_APARTMENTTHREADED as u32) };
    let options = ICoreWebView2EnvironmentOptions::from(environment_options(&ui_language()));
    let made: Rc<RefCell<Option<ICoreWebView2Environment>>> = Rc::default();
    let answer = Rc::clone(&made);
    let finished = CreateCoreWebView2EnvironmentCompletedHandler::wait_for_async_operation(
        Box::new(move |handler| {
            // SAFETY: `folder` is a NUL-terminated UTF-16 path and `options` and `handler` are live COM objects, all
            // alive through the call; WebView2 holds its own references for as long as it needs them. No browser
            // folder is given (null), which means the installed runtime.
            Ok(unsafe {
                CreateCoreWebView2EnvironmentWithOptions(
                    PCWSTR::null(),
                    PCWSTR(folder.as_ptr()),
                    &options,
                    &handler,
                )
            }?)
        }),
        Box::new(move |error, environment| {
            error?;
            *answer.borrow_mut() = environment;
            Ok(())
        }),
    );
    let not_made = || io::Error::other("WebView2's environment could not be made");
    finished.map_err(|_| not_made())?;
    let environment = made.take().ok_or_else(not_made)?;
    // Fail closed on a runtime that may ignore the setting: an error, so that no window is built.
    if !supports_crash_reporting(&environment) {
        return Err(io::Error::other(
            "WebView2 is too old to keep its crash reports on the PC",
        ));
    }
    Ok(environment)
}

/// Whether `environment` comes from a runtime that has custom crash reporting: `ICoreWebView2Environment11` arrived in
/// the same release as `IsCustomCrashReportingEnabled` (WebView2 1.0.1518.46, Microsoft's reference pages for
/// `ICoreWebView2Environment11` and `ICoreWebView2EnvironmentOptions3`). An older runtime can take the options and never
/// read that setting, which would leave its crash reports free to go to Microsoft.
fn supports_custom_crash_reporting<I: Interface>(environment: &I) -> bool {
    environment.cast::<ICoreWebView2Environment11>().is_ok()
}

#[cfg(test)]
mod tests {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    use petalock_core::internals::fsio::testutil::TempDir;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_CHANNEL_SEARCH_KIND_MOST_STABLE, ICoreWebView2Environment7,
    };
    use windows_core::Interface;
    use windows_sys::Win32::System::Com::CoTaskMemFree;

    use super::super::equal_ignoring_case;
    use super::*;

    /// The reason for the whole module: WebView2's crash reports (minidumps, which can hold what the window held) are
    /// handled by Petalock, not sent to Microsoft. Off is WebView2's default, which sends them when the PC's diagnostic
    /// data setting allows it.
    #[test]
    fn custom_crash_reporting_is_on() {
        let options = environment_options("en-US");
        // SAFETY: a plain read of the options object this test owns.
        assert!(unsafe { options.is_custom_crash_reporting_enabled() });
    }

    /// Everything wry 0.57.1's own environment set for this window (`webview2/mod.rs`, `create_environment`) is set the
    /// same: its default browser arguments (the two "mini menu" and SmartScreen switches, and its default of autoplay
    /// on, which Tauri never turns off), browser extensions off, the user's language and the Fluent overlay scroll bars.
    #[test]
    fn the_options_keep_what_wry_set() {
        let options = environment_options("fr-CA");
        // SAFETY: plain reads of the options object this test owns.
        unsafe {
            assert_eq!(
                options.additional_browser_arguments(),
                "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required"
            );
            assert!(!options.are_browser_extensions_enabled());
            assert_eq!(options.language(), "fr-CA");
            assert_eq!(
                options.scroll_bar_style(),
                COREWEBVIEW2_SCROLLBAR_STYLE_FLUENT_OVERLAY
            );
        }
    }

    /// Nothing else differs from wry's options object: the rest is webview2-com's default, as it was for wry.
    #[test]
    fn the_other_options_stay_at_their_defaults() {
        let ours = environment_options("en-US");
        let wrys = CoreWebView2EnvironmentOptions::default();
        // SAFETY: plain reads of two options objects this test owns.
        unsafe {
            assert_eq!(
                ours.target_compatible_browser_version(),
                wrys.target_compatible_browser_version()
            );
            assert!(!ours.allow_single_sign_on_using_os_primary_account());
            assert!(!ours.exclusive_user_data_folder_access());
            assert!(ours.enable_tracking_prevention());
            assert!(ours.scheme_registrations().is_empty());
            assert_eq!(
                ours.channel_search_kind(),
                COREWEBVIEW2_CHANNEL_SEARCH_KIND_MOST_STABLE
            );
            assert_eq!(ours.release_channels(), wrys.release_channels());
        }
    }

    /// Windows' answer is a fixed-size buffer: the name ends at the first NUL, and nothing after it is part of it.
    #[test]
    fn a_locale_name_ends_at_its_first_nul() {
        let mut buffer = [0u16; 32];
        for (slot, unit) in buffer.iter_mut().zip("en-US".encode_utf16()) {
            *slot = unit;
        }
        assert_eq!(locale_name(&buffer), "en-US");
        assert_eq!(locale_name(&[0; 32]), "");
        assert_eq!(locale_name(&[]), "");
    }

    /// The user's own interface language, as a locale name such as `en-US` (or `fil` for a neutral one).
    #[test]
    fn the_language_is_the_users_own() {
        let language = ui_language();
        assert!(!language.is_empty() && language.len() < 32, "{language:?}");
        assert!(
            language
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-'),
            "{language:?}"
        );
        assert!(language.chars().next().unwrap().is_ascii_alphabetic());
    }

    /// A path with a NUL in it cannot be handed to WebView2 (it would read only the part before it): refused, and
    /// nothing is created.
    #[test]
    fn a_folder_with_a_nul_is_refused() {
        let result = create_environment(Path::new("C:\\MU-folder\0MU-more"));
        assert!(result.is_err());
    }

    /// Windows is asked for the real thing, on this thread: an environment is made from the options (WebView2 accepts
    /// every one of them), in a folder that did not exist, which is created, and it is the folder WebView2 says it uses.
    #[test]
    fn the_environment_is_made_in_the_given_folder() {
        // A fresh folder this test owns; the helper removes it at the end (it waits for the browser process to let go).
        let temp = TempDir::new();
        let folder = temp.path().join("webview2");
        assert!(!folder.exists());
        let result = create_environment(&folder);
        let used = result
            .as_ref()
            .map(user_data_folder)
            .map_err(|error| error.to_string());
        let created = folder.is_dir();
        // The environment is let go before the folder is removed.
        drop(result);
        let used = used.expect("WebView2 made the environment");
        assert!(created, "the folder was not created");
        assert!(
            equal_ignoring_case(used.as_os_str(), folder.as_os_str()),
            "WebView2 uses {used:?}, not {folder:?}"
        );
    }

    /// The runtime in use has what custom crash reporting arrived with (the same release as the setting itself), so the
    /// environment made above is one that honours it.
    #[test]
    fn the_runtime_in_use_supports_custom_crash_reporting() {
        let temp = TempDir::new();
        let environment = create_environment(&temp.path().join("webview2"))
            .expect("WebView2 made the environment");
        assert!(supports_custom_crash_reporting(&environment));
    }

    /// Fail closed on an older runtime: one that does not offer `ICoreWebView2Environment11` (which came with
    /// `IsCustomCrashReportingEnabled`, in 1.0.1518.46) could take the options and ignore that setting, so an
    /// environment that lacks the interface is refused. The stand-in is the options object, a real COM object that
    /// has no such interface; the control is a real environment, which has it (above).
    #[test]
    fn an_environment_without_crash_reporting_support_is_refused() {
        let lacking = ICoreWebView2EnvironmentOptions::from(environment_options("en-US"));
        assert!(!supports_custom_crash_reporting(&lacking));
    }

    /// The creation path itself fails closed: with a probe that reports no support, `create_environment_with` (which
    /// `create_environment`, the path the window uses, is made of) makes WebView2's environment, asks the probe once,
    /// and answers an error rather than the environment. The control is the same call with a probe that reports
    /// support, which answers the environment, so the error is the probe's doing.
    #[test]
    fn creation_fails_when_the_runtime_reports_no_support() {
        let asked = std::cell::Cell::new(0);
        let probe = |answer: bool| {
            let asked = &asked;
            move |_: &ICoreWebView2Environment| {
                asked.set(asked.get() + 1);
                answer
            }
        };
        let temp = TempDir::new();
        let refused = create_environment_with(&temp.path().join("refused"), probe(false));
        assert!(refused.is_err(), "an environment came back");
        assert_eq!(asked.get(), 1, "the probe was not asked");
        let accepted = create_environment_with(&temp.path().join("accepted"), probe(true));
        assert!(accepted.is_ok(), "the control was refused");
        assert_eq!(asked.get(), 2);
    }

    /// The user data folder the environment says it keeps its files in.
    fn user_data_folder(environment: &ICoreWebView2Environment) -> OsString {
        let environment = environment
            .cast::<ICoreWebView2Environment7>()
            .expect("the runtime has the interface that names its folder");
        let mut folder = windows_core::PWSTR::null();
        // SAFETY: `environment` is a live COM interface on this thread; the call fills `folder` with a NUL-terminated
        // string that the caller frees with `CoTaskMemFree`, which is done after the copy.
        unsafe {
            environment
                .UserDataFolder(&mut folder)
                .expect("WebView2 named its folder");
            let text = OsString::from_wide(folder.as_wide());
            CoTaskMemFree(folder.0.cast());
            text
        }
    }
}
