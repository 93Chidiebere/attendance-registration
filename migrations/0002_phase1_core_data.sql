-- Phase 1: Core Academic Structure, RBAC Scopes, Venues, and Timetable Slots
-- All tables use UUID primary keys and UTC TIMESTAMPTZ timestamps.

-- 1. Faculties & Departments
CREATE TABLE IF NOT EXISTS faculties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_faculties_updated_at ON faculties;
CREATE TRIGGER trg_faculties_updated_at
  BEFORE UPDATE ON faculties
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS departments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  faculty_id UUID NOT NULL REFERENCES faculties(id) ON DELETE RESTRICT,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_faculty ON departments (faculty_id);

DROP TRIGGER IF EXISTS trg_departments_updated_at ON departments;
CREATE TRIGGER trg_departments_updated_at
  BEFORE UPDATE ON departments
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- Add FK from users.department_id to departments(id) and optional verified portal photo URL
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS portal_photo_url TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_users_department_id'
  ) THEN
    ALTER TABLE users
      ADD CONSTRAINT fk_users_department_id
      FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_users_department ON users (department_id);
CREATE INDEX IF NOT EXISTS idx_users_level ON users (level);

-- 2. Scoped Role Assignments (HOD of department, course rep of offering, etc.)
CREATE TABLE IF NOT EXISTS roles_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('student', 'lecturer', 'course_rep', 'hod', 'admin', 'auditor')),
  scope_type TEXT NOT NULL CHECK (scope_type IN ('global', 'faculty', 'department', 'offering')),
  scope_id UUID NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_roles_assignments_user_role_scope UNIQUE (user_id, role, scope_type, scope_id)
);

CREATE INDEX IF NOT EXISTS idx_roles_assignments_user ON roles_assignments (user_id);
CREATE INDEX IF NOT EXISTS idx_roles_assignments_scope ON roles_assignments (scope_type, scope_id);

DROP TRIGGER IF EXISTS trg_roles_assignments_updated_at ON roles_assignments;
CREATE TRIGGER trg_roles_assignments_updated_at
  BEFORE UPDATE ON roles_assignments
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 3. Academic Sessions & Semesters
CREATE TABLE IF NOT EXISTS academic_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE, -- e.g. '2026/2027'
  starts_on DATE NULL,
  ends_on DATE NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS trg_academic_sessions_updated_at ON academic_sessions;
CREATE TRIGGER trg_academic_sessions_updated_at
  BEFORE UPDATE ON academic_sessions
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS semesters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id UUID NOT NULL REFERENCES academic_sessions(id) ON DELETE CASCADE,
  name TEXT NOT NULL, -- e.g. 'First', 'Second'
  starts_on DATE NULL,
  ends_on DATE NULL,
  is_current BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_semesters_session_name UNIQUE (session_id, name)
);

CREATE INDEX IF NOT EXISTS idx_semesters_session ON semesters (session_id);

DROP TRIGGER IF EXISTS trg_semesters_updated_at ON semesters;
CREATE TRIGGER trg_semesters_updated_at
  BEFORE UPDATE ON semesters
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 4. Courses, Course Offerings, Offering Lecturers, Registrations
CREATE TABLE IF NOT EXISTS courses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  units INTEGER NOT NULL CHECK (units BETWEEN 0 AND 12),
  level INTEGER NOT NULL DEFAULT 100 CHECK (level IN (100, 200, 300, 400, 500, 600)),
  department_id UUID NOT NULL REFERENCES departments(id) ON DELETE RESTRICT,
  is_general BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_courses_department ON courses (department_id);
CREATE INDEX IF NOT EXISTS idx_courses_level ON courses (level);

DROP TRIGGER IF EXISTS trg_courses_updated_at ON courses;
CREATE TRIGGER trg_courses_updated_at
  BEFORE UPDATE ON courses
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS course_offerings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id UUID NOT NULL REFERENCES courses(id) ON DELETE RESTRICT,
  session_id UUID NOT NULL REFERENCES academic_sessions(id) ON DELETE RESTRICT,
  semester_id UUID NOT NULL REFERENCES semesters(id) ON DELETE RESTRICT,
  section TEXT NOT NULL DEFAULT 'A',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_course_offerings_identity UNIQUE (course_id, session_id, semester_id, section)
);

CREATE INDEX IF NOT EXISTS idx_course_offerings_course ON course_offerings (course_id);
CREATE INDEX IF NOT EXISTS idx_course_offerings_session_semester ON course_offerings (session_id, semester_id);

DROP TRIGGER IF EXISTS trg_course_offerings_updated_at ON course_offerings;
CREATE TRIGGER trg_course_offerings_updated_at
  BEFORE UPDATE ON course_offerings
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS offering_lecturers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  lecturer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  role TEXT NOT NULL DEFAULT 'lead' CHECK (role IN ('lead', 'co_lecturer', 'assistant')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_offering_lecturers UNIQUE (offering_id, lecturer_id)
);

CREATE INDEX IF NOT EXISTS idx_offering_lecturers_lecturer ON offering_lecturers (lecturer_id);
CREATE INDEX IF NOT EXISTS idx_offering_lecturers_offering ON offering_lecturers (offering_id);

DROP TRIGGER IF EXISTS trg_offering_lecturers_updated_at ON offering_lecturers;
CREATE TRIGGER trg_offering_lecturers_updated_at
  BEFORE UPDATE ON offering_lecturers
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS registrations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'dropped', 'deferred')),
  source TEXT NOT NULL DEFAULT 'portal_csv',
  registration_type TEXT NOT NULL DEFAULT 'normal' CHECK (registration_type IN ('normal', 'carryover', 'elective', 'general')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_registrations_offering_student UNIQUE (offering_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_registrations_student ON registrations (student_id);
CREATE INDEX IF NOT EXISTS idx_registrations_offering ON registrations (offering_id);
CREATE INDEX IF NOT EXISTS idx_registrations_status ON registrations (status);

DROP TRIGGER IF EXISTS trg_registrations_updated_at ON registrations;
CREATE TRIGGER trg_registrations_updated_at
  BEFORE UPDATE ON registrations
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

-- 5. Venues & Timetable Slots
CREATE TABLE IF NOT EXISTS venues (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  building TEXT NOT NULL,
  capacity INTEGER NOT NULL CHECK (capacity > 0),
  lat DOUBLE PRECISION NULL,
  lng DOUBLE PRECISION NULL,
  tolerance_m INTEGER NOT NULL DEFAULT 50 CHECK (tolerance_m BETWEEN 10 AND 2000),
  network_cidrs TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  proximity_policy JSONB NOT NULL DEFAULT '{"mode": "standard", "requireNetworkForHigh": false}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_venues_building ON venues (building);

DROP TRIGGER IF EXISTS trg_venues_updated_at ON venues;
CREATE TRIGGER trg_venues_updated_at
  BEFORE UPDATE ON venues
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS timetable_slots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  offering_id UUID NOT NULL REFERENCES course_offerings(id) ON DELETE CASCADE,
  venue_id UUID NOT NULL REFERENCES venues(id) ON DELETE RESTRICT,
  lecturer_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6), -- 0=Sun..6=Sat
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_timetable_slots_time CHECK (end_time > start_time),
  CONSTRAINT chk_timetable_slots_dates CHECK (valid_to >= valid_from)
);

CREATE INDEX IF NOT EXISTS idx_timetable_slots_offering ON timetable_slots (offering_id);
CREATE INDEX IF NOT EXISTS idx_timetable_slots_lecturer ON timetable_slots (lecturer_id);
CREATE INDEX IF NOT EXISTS idx_timetable_slots_venue_weekday ON timetable_slots (venue_id, weekday);

DROP TRIGGER IF EXISTS trg_timetable_slots_updated_at ON timetable_slots;
CREATE TRIGGER trg_timetable_slots_updated_at
  BEFORE UPDATE ON timetable_slots
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
