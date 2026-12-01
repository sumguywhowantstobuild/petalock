//! Real calibration, still covered: a build that carries `test-internals` but whose test code never calls
//! `use_floor_for_test_vaults` calibrates a new vault's password slot for this machine, as the shipped app does.
//!
//! This file holds exactly one test and is its own test binary (so its own process): the switch is process-wide, and
//! any other test in the process that turned it on would end this one's proof. Never call the switch here, and never
//! add a second test; `scripts/test-cost-guard.mjs` refuses a call to it from anywhere but test code, and this file's
//! own check is the count below.

use petalock_core::Vault;
use petalock_core::internals::header::{HEADER_FILE, parse_header};
use petalock_core::internals::kdf_cost::{calibrations, floor_is_on};
use petalock_core::internals::slots::SlotType;
use std::fs;

#[test]
fn a_feature_build_without_the_switch_calibrates() {
    assert!(
        !floor_is_on(),
        "the floor switch is off until test code turns it on"
    );
    assert_eq!(calibrations(), 0, "nothing in this process calibrated yet");

    let parent = tempfile::tempdir().unwrap();
    let created = Vault::create(parent.path(), "Family", "correct horse battery").unwrap();
    let dir = created.vault.dir().to_path_buf();
    drop(created);

    // The creation took the calibrating branch of the seam, once, counted by the seam itself.
    assert_eq!(calibrations(), 1, "creation calibrated exactly once");
    assert!(!floor_is_on());

    // And what it stored is a cost a read accepts, at or above the floor in every part.
    let header = parse_header(&fs::read(dir.join(HEADER_FILE)).unwrap()).unwrap();
    let settings = header
        .slots
        .iter()
        .find(|slot| slot.slot_type == SlotType::Password)
        .and_then(|slot| slot.kdf)
        .expect("the password slot holds cost settings");
    settings.validate_for_read().unwrap();
    let floor = petalock_core::internals::kdf::FLOOR;
    assert!(settings.memory_kib >= floor.memory_kib, "{settings:?}");
    assert!(settings.iterations >= floor.iterations, "{settings:?}");
    assert_eq!(settings.parallelism, floor.parallelism, "{settings:?}");
}
