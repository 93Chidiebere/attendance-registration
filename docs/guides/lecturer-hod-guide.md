# Lecturer & Head of Department (HOD) Guide

**Audience:** Course Lecturers, Co-Lecturers (Team-Taught Courses), Heads of Department  
**Portal URL:** `https://trinityattendance.online`

---

## 1. Opening a Class Session (`/lecturer`)

1. Sign in via University Portal SSO and tap **My Sessions & Timetable** (`/lecturer`).
2. **Scheduled Class:** Up to **15 minutes before** (and up to 30 minutes after) your scheduled lecture start time, tap **Open Session**.
   - On team-taught courses, whichever lecturer opens the session activates the single shared register for the entire class.
3. **Unscheduled / Makeup Class (`+ Start Live Session Now`):**
   - If you need to hold an unscheduled makeup class, click **`+ Start Live Session Now`**, pick your course and venue, and open immediately.
   - Attendance works normally, and your HOD is automatically notified for oversight transparency.

---

## 2. Displaying the Anti-Share Live QR Code

1. Tap **Display Live QR** on your open session.
2. Project the screen (or tap **Compact Desk Mode** if you prefer to display the QR on your desk tablet/phone without covering your lecture slides).
3. Key live features on the QR screen:
   - **Opaque rotating QR (every 15s):** Contains no copyable link and expires quickly, preventing students from sharing screenshots to friends in hostels.
   - **Live Headcount (`STUDENTS CHECKED IN`):** Updates automatically every **2 seconds** via Live SSE. Glance at the count and compare it with the students physically in the room!
   - **Screen Awake:** Keeps your laptop/tablet display from sleeping while the QR is open.
   - **Late Arrivals:** Students delayed by traffic still scan only **once** on arrival within the scan window (default 45 minutes — marked `Present` in the first 15 minutes, `Late` afterward).

---

## 3. Closing Your Session

When the lecture finishes (or after the scan window), type an optional **Lecture Topic Note** (e.g., *Week 4 — Operating System Scheduling*) and click **Close Session & Stop QR**. The QR immediately stops issuing tokens and the session locks.

---

## 4. Review Queue & Individual Overrides (`/review`, `/lecturer`)

- **Review Queue (`/review`):** Check flagged entries such as:
  - `face_opted_out_supervised` (students who opted out of biometrics and require visual confirmation)
  - `shared_device` (multiple students signed in on the same phone during one session)
  - `low_proximity` / `location_denied` (when proximity enforcement is enabled)
  - Approve or Reject each entry with one tap and an optional note.
- **Manual Individual Override (`/lecturer`):**
  - If a student's phone battery died or camera failed, click **Manual Override** on the session card, enter their **exact matric number**, choose a reason code (`dead_battery`, `device_malfunction`, `medical`, `official_assignment`), and add a brief note.
  - **No bulk-mark:** Every override is individual and audit-logged.
  - **Semester Cap:** After **3 overrides** for a student in one semester, additional overrides automatically route to the **HOD** for approval.

---

## 5. Reschedules, Cancellations & HOD Oversight (`/hod/reschedules`, `/hod/oversight`)

- **Lecturers:** Can cancel a class with a reason code (excluded from student attendance denominators so students are never penalized for cancelled classes) or submit a **Reschedule Request** (automatically checked for venue clashes, student clashes, and restricted teaching windows).
- **HODs (`/hod/reschedules` & `/hod/oversight`):**
  - Approve or reject department **Reschedule Requests** (approving automatically spawns the new authorised class session).
  - Review and decide **Over-Cap Manual Overrides** and **Student Attendance Disputes**.
  - View **Lecturer-Absent Evidence** aggregated when multiple registered students report an un-opened class.
  - Access department **Lecturer Accountability & Student Eligibility Reports** on `/reports`.
