use ade_core::Policy;
use serde_json::json;

/// The settings screen restores to these values (src/lib/settingsCatalog.ts pins the same literal).
#[test]
fn policy_default_matches_the_interface_catalog() {
    assert_eq!(
        serde_json::to_value(Policy::default()).unwrap(),
        json!({"concurrency":3,"write":true,"commands":false,"requireSandbox":false,
               "offline":false,"retentionDays":30})
    );
}
