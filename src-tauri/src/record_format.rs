//! Inspect the envelope without allocating/cloning every historical record.
//! RawValue validates JSON syntax and preserves the submitted data on disk.
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::collections::{BTreeMap, BTreeSet};

fn unique_map<'de, D, T>(deserializer: D) -> Result<BTreeMap<String, T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    struct Unique<T>(std::marker::PhantomData<T>);
    impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for Unique<T> {
        type Value = BTreeMap<String, T>;
        fn expecting(&self, formatter: &mut std::fmt::Formatter) -> std::fmt::Result {
            formatter.write_str("an object without duplicate keys")
        }
        fn visit_map<A: serde::de::MapAccess<'de>>(
            self,
            mut source: A,
        ) -> Result<Self::Value, A::Error> {
            let mut output = BTreeMap::new();
            while let Some((key, value)) = source.next_entry::<String, T>()? {
                if output.insert(key, value).is_some() {
                    return Err(serde::de::Error::custom("duplicate object key"));
                }
            }
            Ok(output)
        }
    }
    deserializer.deserialize_map(Unique(std::marker::PhantomData))
}

#[derive(Deserialize)]
struct RawFields<'a>(
    #[serde(borrow, deserialize_with = "unique_map")] BTreeMap<String, &'a RawValue>,
);

#[derive(Deserialize)]
struct DataShape<'a> {
    version: u64,
    #[serde(borrow)]
    timers: &'a RawValue,
    #[serde(borrow)]
    sessions: &'a RawValue,
    #[serde(borrow)]
    projects: &'a RawValue,
    #[serde(borrow)]
    settings: &'a RawValue,
}

pub fn valid_data(raw: &RawValue) -> bool {
    let Ok(data) = serde_json::from_str::<DataShape<'_>>(raw.get()) else {
        return false;
    };
    matches!(data.version, 1 | 2)
        && [data.timers, data.sessions, data.projects]
            .iter()
            .all(|value| value.get().starts_with('['))
        && data.settings.get().starts_with('{')
}

pub fn session_count(raw: &RawValue) -> Result<usize, serde_json::Error> {
    let data: DataShape<'_> = serde_json::from_str(raw.get())?;
    // Borrow each record slice; do not materialize its nested objects or history.
    let sessions: Vec<&RawValue> = serde_json::from_str(data.sessions.get())?;
    Ok(sessions.len())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot<'a> {
    day: &'a str,
    created_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
    data: &'a RawValue,
}

pub fn encode_snapshot(
    data: &RawValue,
    day: &str,
    created_at: u64,
    id: Option<&str>,
    reason: Option<&str>,
) -> Result<Vec<u8>, serde_json::Error> {
    let mut bytes = Vec::with_capacity(data.get().len() + 256);
    serde_json::to_writer(
        &mut bytes,
        &Snapshot {
            day,
            created_at,
            id,
            reason,
            data,
        },
    )?;
    Ok(bytes)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Current<'a> {
    revision: u64,
    writer: String,
    saved_at: f64,
    #[serde(borrow)]
    data: &'a RawValue,
}

#[derive(Deserialize)]
struct Envelope<'a> {
    #[serde(borrow)]
    current: Current<'a>,
}

pub fn revision(raw: &str) -> Result<u64, ()> {
    current_data(raw).map(|(revision, _)| revision)
}

pub fn current_data(raw: &str) -> Result<(u64, &RawValue), ()> {
    let envelope: Envelope<'_> = serde_json::from_str(raw).map_err(|_| ())?;
    let row = envelope.current;
    // Keep the existing envelope contract, including escaped writer strings.
    let _ = row.writer;
    if row.revision == 0
        || row.revision >= 9_007_199_254_740_991
        || !row.saved_at.is_finite()
        || !valid_data(row.data)
    {
        return Err(());
    }
    Ok((row.revision, row.data))
}

/// Timer arithmetic belongs to freezeBackup in the frontend. This boundary
/// only accepts the same ordered timer identities in an explicitly paused form.
pub fn with_frozen_timers(data: &RawValue, timers: &RawValue) -> Result<Box<RawValue>, ()> {
    #[derive(Deserialize)]
    struct TimerId {
        id: String,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FrozenTimer<'a> {
        id: String,
        running: bool,
        #[serde(borrow)]
        started_at: &'a RawValue,
    }
    let mut fields = serde_json::from_str::<RawFields<'_>>(data.get())
        .map_err(|_| ())?
        .0;
    let current: Vec<TimerId> =
        serde_json::from_str(fields.get("timers").ok_or(())?.get()).map_err(|_| ())?;
    let frozen: Vec<FrozenTimer<'_>> = serde_json::from_str(timers.get()).map_err(|_| ())?;
    if current.len() != frozen.len() {
        return Err(());
    }
    let mut ids = BTreeSet::new();
    for (before, after) in current.iter().zip(&frozen) {
        if before.id.is_empty()
            || before.id != after.id
            || !ids.insert(&before.id)
            || after.running
            || after.started_at.get() != "null"
        {
            return Err(());
        }
    }
    fields.insert("timers".into(), timers);
    serde_json::value::to_raw_value(&fields).map_err(|_| ())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArraySplice<'a> {
    index: usize,
    delete_count: usize,
    #[serde(borrow)]
    items: Vec<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MapPatch<'a> {
    #[serde(default, borrow, deserialize_with = "unique_map")]
    set: BTreeMap<String, &'a RawValue>,
    #[serde(default)]
    remove: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WritePatch<'a> {
    pub writer: String,
    pub expected_revision: u64,
    pub expected_token: Option<String>,
    #[serde(default, borrow, deserialize_with = "unique_map")]
    replace: BTreeMap<String, &'a RawValue>,
    #[serde(default, borrow, deserialize_with = "unique_map")]
    arrays: BTreeMap<String, Vec<ArraySplice<'a>>>,
    #[serde(default, borrow, deserialize_with = "unique_map")]
    maps: BTreeMap<String, MapPatch<'a>>,
}

/// Patch only a revision-checked immutable base. Untouched values remain borrowed
/// JSON, including future fields, original number spellings and escaped text.
pub fn apply_patch(data: &RawValue, patch: &WritePatch<'_>) -> Result<Box<RawValue>, ()> {
    let mut fields = serde_json::from_str::<RawFields<'_>>(data.get())
        .map_err(|_| ())?
        .0;
    let mut changed = BTreeMap::new();
    let mut used = BTreeSet::new();
    for (key, value) in &patch.replace {
        used.insert(key);
        fields.insert(key.clone(), value);
    }
    for (key, operations) in &patch.arrays {
        if ![
            "timers", "sessions", "projects", "tasks", "routines", "history",
        ]
        .contains(&key.as_str())
            || !used.insert(key)
        {
            return Err(());
        }
        let mut rows: Vec<&RawValue> = match fields.get(key) {
            Some(raw) => serde_json::from_str(raw.get()).map_err(|_| ())?,
            None if ["tasks", "routines", "history"].contains(&key.as_str()) => Vec::new(),
            None => return Err(()),
        };
        for operation in operations {
            let end = operation
                .index
                .checked_add(operation.delete_count)
                .ok_or(())?;
            if operation.index > rows.len() || end > rows.len() {
                return Err(());
            }
            rows.splice(operation.index..end, operation.items.iter().copied());
        }
        changed.insert(
            key.clone(),
            serde_json::value::to_raw_value(&rows).map_err(|_| ())?,
        );
    }
    for (key, operation) in &patch.maps {
        if key != "versions" || !used.insert(key) {
            return Err(());
        }
        let mut values: BTreeMap<String, &RawValue> = match fields.get(key) {
            Some(raw) => {
                serde_json::from_str::<RawFields<'_>>(raw.get())
                    .map_err(|_| ())?
                    .0
            }
            None => BTreeMap::new(),
        };
        let mut removed = BTreeSet::new();
        for key in &operation.remove {
            if operation.set.contains_key(key) || !removed.insert(key) {
                return Err(());
            }
            values.remove(key);
        }
        for (key, value) in &operation.set {
            values.insert(key.clone(), value);
        }
        changed.insert(
            key.clone(),
            serde_json::value::to_raw_value(&values).map_err(|_| ())?,
        );
    }
    for (key, value) in &changed {
        fields.insert(key.clone(), value);
    }
    let result = serde_json::value::to_raw_value(&fields).map_err(|_| ())?;
    if !valid_data(&result) {
        return Err(());
    }
    Ok(result)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteReceipt {
    pub revision: u64,
    pub writer: String,
    pub saved_at: u64,
}

#[derive(Serialize)]
struct Record<'a> {
    #[serde(flatten)]
    receipt: &'a WriteReceipt,
    data: &'a RawValue,
}

#[derive(Serialize)]
struct SavedEnvelope<'a> {
    current: Record<'a>,
}

pub fn encode(data: &RawValue, receipt: &WriteReceipt) -> Result<Vec<u8>, serde_json::Error> {
    let mut bytes = Vec::with_capacity(data.get().len() + receipt.writer.len() + 128);
    serde_json::to_writer(
        &mut bytes,
        &SavedEnvelope {
            current: Record { receipt, data },
        },
    )?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_record_preserves_text_numbers_and_unknown_data_fields() {
        let source = r#"{ "version":2, "timers":[], "sessions":[{"name":"긴 원문 🚀 \u0022메모\u0022","duration":12.3456789}], "projects":[], "settings":{}, "extra":{"kept":true} }"#;
        let data: &RawValue = serde_json::from_str(source).unwrap();
        assert!(valid_data(data));
        let receipt = WriteReceipt {
            revision: 7,
            writer: "기기\n\"이름\"".into(),
            saved_at: 1234,
        };
        let bytes = encode(data, &receipt).unwrap();
        let saved = String::from_utf8(bytes).unwrap();
        assert!(saved.contains(source));
        assert_eq!(revision(&saved), Ok(7));
        let row: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(
            row["current"]["data"],
            serde_json::from_str::<serde_json::Value>(source).unwrap()
        );
        assert!(serde_json::to_value(&receipt)
            .unwrap()
            .get("data")
            .is_none());
    }

    #[test]
    fn malformed_envelopes_and_wrong_collection_shapes_are_not_accepted() {
        for raw in [
            "null",
            "{}",
            "{\"current\":{}",
            r#"{"current":{"revision":0,"writer":"old","savedAt":1,"data":{}}}"#,
        ] {
            assert!(revision(raw).is_err());
        }
        for source in [
            r#"{"version":2,"timers":{},"sessions":[],"projects":[],"settings":{}}"#,
            r#"{"version":2,"timers":[],"sessions":[],"projects":[],"settings":[]}"#,
            r#"{"version":3,"timers":[],"sessions":[],"projects":[],"settings":{}}"#,
        ] {
            assert!(!valid_data(serde_json::from_str(source).unwrap()));
        }
    }
}
