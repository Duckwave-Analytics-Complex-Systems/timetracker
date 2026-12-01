//! Projects: CRUD, plan fields (dates, budget, description) and archiving.

use super::timer::pause_all;
use super::Db;
use rusqlite::{params, Connection, OptionalExtension, Result as SqlResult, Row};
use serde::{Deserialize, Serialize};

/// A project as the frontend sees it. Field names stay snake_case in JS.
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub hourly_rate: f64,
    /// Seconds of closed sessions. A running timer adds `now - run_started_at`.
    pub total_seconds: i64,
    pub is_running: bool,
    /// Unix ms when the open session started (only while running).
    pub run_started_at: Option<i64>,
    pub created_at: i64,
    /// "Filed" projects: hidden from the main list, kept with their history.
    pub archived: bool,
    pub archived_at: Option<i64>,
    /// What the project paid in the end, entered when it is ended. Mostly for
    /// projects without an hourly rate; `None` means the bill comes from hours.
    pub final_payment: Option<f64>,
    /// Small base64 `data:` URL, resized client-side before it gets here.
    pub logo_data: Option<String>,
    /// People billing the tracked time at once. Always >= 1.
    pub people_count: i64,
    pub description: Option<String>,
    pub start_day: Option<String>,
    pub due_day: Option<String>,
    /// Explicit budget. When `None`, the budget is the sum of phase estimates.
    pub budget_hours: Option<f64>,
    /// Budget as the project's total cost, in its currency. Set instead of
    /// `budget_hours`; turned into hours with `hourly_rate` (js/project/estimation.js).
    #[serde(default)]
    pub budget_amount: Option<f64>,
    pub active_phase_id: Option<String>,
    pub active_phase_name: Option<String>,
    pub active_phase_color: Option<i64>,
    pub active_feature_id: Option<String>,
    pub active_feature_name: Option<String>,
    pub active_feature_color: Option<i64>,
    /// Set while running a session started on another device (cloud sync).
    pub run_device: Option<String>,
    /// Has more than one member. `total_seconds` then counts everyone's time.
    pub shared: bool,
    /// False if someone else owns it. Then only phases, features and your own
    /// time can be changed here. True for an admin of its organization too.
    pub is_owner: bool,
    /// The organization it belongs to; `None` = a personal project.
    #[serde(default)]
    pub org_id: Option<String>,
    /// Seen only as an admin of its organization: you can change it, but you
    /// aren't one of its members (and don't own it).
    #[serde(default)]
    pub managed_only: bool,
    /// Unix ms when your last session on it ended; `None` = never tracked by
    /// you. The free plan keeps the timer on the last used (js/core/plan.js).
    #[serde(default)]
    pub last_used_at: Option<i64>,
}

impl Project {
    /// Tracked seconds including the open session, as of `now` (ms).
    pub fn live_seconds(&self, now: i64) -> i64 {
        let open = self.run_started_at.filter(|_| self.is_running).map(|s| ((now - s) / 1000).max(0));
        self.total_seconds + open.unwrap_or(0)
    }

    /// Bill = hours x hourly_rate x people_count. A shared project ignores
    /// people_count, since its hours already come from each person.
    /// Mirrors `bill()` in js/core/model.js.
    pub fn bill(&self, seconds: i64) -> f64 {
        let people = if self.shared { 1 } else { self.people_count.max(1) };
        (seconds as f64 / 3600.0) * self.hourly_rate * people as f64
    }
}

/// Plan fields edited from the project window's Schedule tab.
#[derive(Debug, Deserialize)]
pub struct PlanInput {
    pub description: Option<String>,
    pub start_day: Option<String>,
    pub due_day: Option<String>,
    pub budget_hours: Option<f64>,
    #[serde(default)]
    pub budget_amount: Option<f64>,
}

const SELECT_PROJECT: &str = "
    SELECT p.id, p.name, p.hourly_rate, p.total_seconds, p.is_running, p.run_started_at,
           p.created_at, p.archived, p.archived_at, p.logo_data, p.people_count,
           p.description, p.start_day, p.due_day, p.budget_hours,
           p.active_phase_id, ph.name, ph.color, p.run_device,
           p.active_feature_id, f.name, f.color,
           (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) > 1,
           COALESCE((SELECT m.role FROM project_members m WHERE m.project_id = p.id
                     AND m.user_id = (SELECT value FROM sync_meta WHERE key = 'user_id')), 'owner') = 'owner',
           p.final_payment, p.org_id,
           EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id)
             AND NOT EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id
                             AND m.user_id = (SELECT value FROM sync_meta WHERE key = 'user_id')),
           (SELECT MAX(e.end_ts) FROM time_entries e WHERE e.project_id = p.id AND e.user_id IS NULL),
           p.budget_amount
    FROM projects p
    LEFT JOIN phases ph ON ph.id = p.active_phase_id
    LEFT JOIN features f ON f.id = p.active_feature_id";

fn from_row(r: &Row) -> SqlResult<Project> {
    Ok(Project {
        id: r.get(0)?,
        name: r.get(1)?,
        hourly_rate: r.get(2)?,
        total_seconds: r.get(3)?,
        is_running: r.get::<_, i64>(4)? != 0,
        run_started_at: r.get(5)?,
        created_at: r.get(6)?,
        archived: r.get::<_, i64>(7)? != 0,
        archived_at: r.get(8)?,
        logo_data: r.get(9)?,
        people_count: r.get(10)?,
        description: r.get(11)?,
        start_day: r.get(12)?,
        due_day: r.get(13)?,
        budget_hours: r.get(14)?,
        active_phase_id: r.get(15)?,
        active_phase_name: r.get(16)?,
        active_phase_color: r.get(17)?,
        run_device: r.get(18)?,
        active_feature_id: r.get(19)?,
        active_feature_name: r.get(20)?,
        active_feature_color: r.get(21)?,
        shared: r.get(22)?,
        is_owner: r.get(23)?,
        final_payment: r.get(24)?,
        org_id: r.get(25)?,
        managed_only: r.get(26)?,
        last_used_at: r.get(27)?,
        budget_amount: r.get(28)?,
    })
}

/// Empty strings from form fields mean "not set".
fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

fn positive(amount: Option<f64>) -> Option<f64> {
    amount.filter(|a| a.is_finite() && *a > 0.0)
}

/// Pauses the timer if it is running on this project, booking its open session.
fn stop_if_running(conn: &Connection, id: &str, now: i64) -> SqlResult<()> {
    let running: bool = conn.query_row(
        "SELECT is_running FROM projects WHERE id = ?1",
        params![id],
        |r| Ok(r.get::<_, i64>(0)? != 0),
    )?;
    if running {
        pause_all(conn, now)?;
    }
    Ok(())
}

impl Db {
    /// Active projects oldest first, or archived ones most recently filed first.
    pub fn list_projects(&self, archived: bool) -> SqlResult<Vec<Project>> {
        let order = if archived { "p.archived_at DESC" } else { "p.created_at ASC" };
        let sql = format!("{SELECT_PROJECT} WHERE p.archived = ?1 ORDER BY {order}");
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(params![archived as i64], from_row)?;
        rows.collect()
    }

    pub fn get_project(&self, id: &str) -> SqlResult<Option<Project>> {
        let conn = self.conn();
        conn.query_row(&format!("{SELECT_PROJECT} WHERE p.id = ?1"), params![id], from_row)
            .optional()
    }

    pub fn create_project(&self, id: &str, name: &str, hourly_rate: f64, people_count: i64, now: i64) -> SqlResult<()> {
        self.conn().execute(
            "INSERT INTO projects (id, name, hourly_rate, created_at, people_count) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, name, hourly_rate, now, people_count.max(1)],
        )?;
        Ok(())
    }

    /// Moves a project into an organization, or back to personal (`None`). It
    /// goes up with the project row; the server keeps the old value if you
    /// may not make the change (see `guard_project()` in supabase/schema.sql).
    pub fn set_project_org(&self, id: &str, org_id: Option<&str>) -> SqlResult<()> {
        self.conn().execute("UPDATE projects SET org_id = ?1 WHERE id = ?2", params![org_id, id])?;
        Ok(())
    }

    pub fn update_project(&self, id: &str, name: &str, hourly_rate: f64, people_count: i64) -> SqlResult<()> {
        self.conn().execute(
            "UPDATE projects SET name = ?1, hourly_rate = ?2, people_count = ?3 WHERE id = ?4",
            params![name, hourly_rate, people_count.max(1), id],
        )?;
        Ok(())
    }

    /// The budget is in hours or a total cost, never both: a cost wins.
    pub fn update_plan(&self, id: &str, plan: &PlanInput) -> SqlResult<()> {
        let amount = positive(plan.budget_amount);
        let hours = if amount.is_some() { None } else { positive(plan.budget_hours) };
        self.conn().execute(
            "UPDATE projects SET description = ?1, start_day = ?2, due_day = ?3, budget_hours = ?4,
                                 budget_amount = ?5 WHERE id = ?6",
            params![
                non_empty(&plan.description),
                non_empty(&plan.start_day),
                non_empty(&plan.due_day),
                hours,
                amount,
                id
            ],
        )?;
        Ok(())
    }

    pub fn set_logo(&self, id: &str, logo_data: Option<String>) -> SqlResult<()> {
        self.conn()
            .execute("UPDATE projects SET logo_data = ?1 WHERE id = ?2", params![logo_data, id])?;
        Ok(())
    }

    /// Files (`archived = true`) or restores a project. Filing a running
    /// project stops its timer first, so its time is saved up to `now`.
    /// Restoring keeps any final payment, so ending it again starts from it.
    pub fn set_archived(&self, id: &str, archived: bool, now: i64) -> SqlResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if archived {
            stop_if_running(&tx, id, now)?;
        }
        tx.execute(
            "UPDATE projects SET archived = ?1, archived_at = ?2 WHERE id = ?3",
            params![archived as i64, archived.then_some(now), id],
        )?;
        tx.commit()
    }

    /// Ends a project: files it like `set_archived` and records what it paid
    /// in total (`None` or a non-positive amount clears it).
    pub fn end_project(&self, id: &str, final_payment: Option<f64>, now: i64) -> SqlResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        stop_if_running(&tx, id, now)?;
        tx.execute(
            "UPDATE projects SET archived = 1, archived_at = ?1, final_payment = ?2 WHERE id = ?3",
            params![now, positive(final_payment), id],
        )?;
        tx.commit()
    }

    /// Changes the final payment of a project, ended or not.
    pub fn set_final_payment(&self, id: &str, final_payment: Option<f64>) -> SqlResult<()> {
        self.conn().execute(
            "UPDATE projects SET final_payment = ?1 WHERE id = ?2",
            params![positive(final_payment), id],
        )?;
        Ok(())
    }

    pub fn delete_project(&self, id: &str) -> SqlResult<()> {
        // Entries, daily rows, phases and features go with it (ON DELETE CASCADE).
        self.conn().execute("DELETE FROM projects WHERE id = ?1", params![id])?;
        Ok(())
    }

    /// Forgets all your tracked time. Teammates' time, the schedule (phases,
    /// dates) and features are kept.
    pub fn reset_project(&self, id: &str) -> SqlResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute(
            "UPDATE projects SET is_running = 0, run_started_at = NULL, last_alive_at = NULL, run_note = NULL,
                total_seconds = (SELECT COALESCE(SUM(seconds), 0) FROM time_entries
                                 WHERE project_id = ?1 AND user_id IS NOT NULL)
             WHERE id = ?1",
            params![id],
        )?;
        tx.execute("DELETE FROM time_entries WHERE project_id = ?1 AND user_id IS NULL", params![id])?;
        tx.execute("DELETE FROM daily_totals WHERE project_id = ?1", params![id])?;
        tx.commit()
    }
}
