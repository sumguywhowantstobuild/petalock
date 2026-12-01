//! Shared by the integration tests that make vaults (each declares `mod common;`). Every vault they make goes through
//! [`create`] or [`create_with_id`], which switch the floor cost on first: the cheapest key derivation a read accepts
//! (64 MiB, 3 passes), instead of the one-second calibration a real vault gets. The password-and-recovery behaviour
//! under test does not depend on the cost; the unit tests and `tests/real_calibration.rs` cover calibration itself.
//!
//! This is test code: the switch may be called only from here, from `cfg(test)` code and from other files under
//! `tests/` (`scripts/test-cost-guard.mjs` refuses any other call).

use petalock_core::ids::VaultId;
use petalock_core::internals::kdf_cost::use_floor_for_test_vaults;
use petalock_core::{CreatedVault, Result, Vault};
use std::path::Path;

/// `Vault::create` with the floor cost.
#[allow(dead_code)] // each test file that declares this module uses the ones it needs
pub fn create(parent: &Path, name: &str, password: &str) -> Result<CreatedVault> {
    use_floor_for_test_vaults();
    Vault::create(parent, name, password)
}

/// `Vault::create_with_id` with the floor cost.
#[allow(dead_code)] // each test file that declares this module uses the ones it needs
pub fn create_with_id(
    parent: &Path,
    name: &str,
    password: &str,
    id: VaultId,
) -> Result<CreatedVault> {
    use_floor_for_test_vaults();
    Vault::create_with_id(parent, name, password, id)
}
