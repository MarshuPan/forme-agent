//! A finite calendar is carried by each independent scheduled intention.
use forme_protocol as p;
use serde::{Deserialize, Serialize};

const DAY: i64 = 86_400_000;
const MINUTE: i64 = 60_000;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Series {
    schema_version: p::SchemaVersion,
    id: String,
    cadence: Cadence,
    times: Vec<p::Timestamp>,
    offsets: Vec<i16>,
}

#[derive(Deserialize, Serialize)]
enum Cadence {
    Daily,
    Weekdays,
    Weekly,
}

impl Series {
    pub(super) fn matches(&self, command: &str, at: p::Timestamp) -> bool {
        if self.schema_version != p::SchemaVersion(1)
            || !(2..=12).contains(&self.times.len())
            || self.times.len() != self.offsets.len()
            || !self.id.strip_prefix(super::PREFIX).is_some_and(|suffix| {
                (1..=77).contains(&suffix.len())
                    && suffix
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
        {
            return false;
        }
        let mut previous = None;
        let mut matched = false;
        for (index, (&instant, &offset)) in self.times.iter().zip(&self.offsets).enumerate() {
            if !(1..=8_640_000_000_000_000).contains(&instant)
                || !(-720..=840).contains(&offset)
                || instant % MINUTE != 0
            {
                return false;
            }
            // Unix epoch was a Thursday. Check the local calendar, including
            // 23/25-hour days, without relying on the server's time zone.
            let local = instant + i64::from(offset) * MINUTE;
            let weekday = (local.div_euclid(DAY) + 3).rem_euclid(7);
            if matches!(self.cadence, Cadence::Weekdays) && weekday >= 5 {
                return false;
            }
            if let Some((prev_utc, prev_local, prev_offset)) = previous {
                let days = match self.cadence {
                    Cadence::Weekly => 7,
                    Cadence::Weekdays if weekday == 0 => 3,
                    _ => 1,
                };
                if instant <= prev_utc
                    || local - prev_local != days * DAY
                    || offset.abs_diff(prev_offset) > 120
                {
                    return false;
                }
            }
            previous = Some((instant, local, offset));
            if instant == at {
                matched = command == format!("{}-{}", self.id, index + 1);
            }
        }
        matched
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample(cadence: Cadence, dates: &[i64]) -> Series {
        Series {
            schema_version: p::SchemaVersion(1),
            id: "bot-plan:week".into(),
            cadence,
            times: dates.iter().map(|day| day * DAY + 10 * 3_600_000).collect(),
            offsets: vec![0; dates.len()],
        }
    }

    #[test]
    fn calendar_validates_weekend_rollover_and_command_position() {
        let ok = sample(Cadence::Weekdays, &[1, 4, 5]); // Friday, Monday, Tuesday
        assert!(ok.matches("bot-plan:week-2", ok.times[1]));
        assert!(!ok.matches("bot-plan:week-1", ok.times[1]));
        assert!(!ok.matches("bot-plan:week-2", ok.times[1] + 1));
        for days in [&[1, 2][..], &[1, 5], &[1], &[1, 1], &[5, 4]] {
            let bad = sample(Cadence::Weekdays, days);
            assert!(!bad.matches("bot-plan:week-1", bad.times[0]));
        }
    }

    #[test]
    fn calendar_preserves_local_clock_and_rejects_malformed_sequences() {
        let mut s = sample(Cadence::Daily, &[1, 2]);
        s.offsets = vec![-300, -240];
        assert!(!s.matches("bot-plan:week-1", s.times[0]));
        s.times[1] -= 3_600_000;
        assert!(s.matches("bot-plan:week-1", s.times[0]));
        s.offsets.clear();
        assert!(!s.matches("bot-plan:week-1", s.times[0]));
        let weekly = sample(Cadence::Weekly, &[1, 8, 15]);
        assert!(weekly.matches("bot-plan:week-3", weekly.times[2]));
        let oversized = sample(Cadence::Daily, &(1..=13).collect::<Vec<_>>());
        assert!(!oversized.matches("bot-plan:week-1", oversized.times[0]));
    }
}
