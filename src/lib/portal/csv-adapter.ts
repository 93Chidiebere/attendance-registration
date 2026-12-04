import fs from "fs";
import path from "path";
import { parseCsvRows } from "@/lib/portal/csv-parser";
import type {
  PortalAdapter,
  PortalCourseRecord,
  PortalOfferingRecord,
  PortalPhotoResult,
  PortalRegistrationRecord,
  PortalSlotRecord,
  PortalStaffRecord,
  PortalStudentRecord,
  PortalVenueRecord,
} from "@/lib/portal/types";

export interface CsvPortalBundle {
  studentsCsv?: string;
  staffCsv?: string;
  coursesCsv?: string;
  offeringsCsv?: string;
  registrationsCsv?: string;
  venuesCsv?: string;
  slotsCsv?: string;
}

function parseBool(raw: string | undefined): boolean {
  return raw?.toLowerCase() === "true" || raw === "1" || raw?.toLowerCase() === "yes";
}

export class CsvPortalAdapter implements PortalAdapter {
  public readonly sourceName = "portal_csv";
  private readonly bundle: CsvPortalBundle;

  constructor(bundle: CsvPortalBundle) {
    this.bundle = bundle;
  }

  static fromDirectory(dirPath: string): CsvPortalAdapter {
    const readOptional = (filename: string): string | undefined => {
      const full = path.join(dirPath, filename);
      return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
    };

    return new CsvPortalAdapter({
      studentsCsv: readOptional("students.csv"),
      staffCsv: readOptional("staff.csv"),
      coursesCsv: readOptional("courses.csv"),
      offeringsCsv: readOptional("offerings.csv"),
      registrationsCsv: readOptional("registrations.csv"),
      venuesCsv: readOptional("venues.csv"),
      slotsCsv: readOptional("timetable_slots.csv"),
    });
  }

  async getStudents(): Promise<PortalStudentRecord[]> {
    if (!this.bundle.studentsCsv) return [];
    const rows = parseCsvRows(this.bundle.studentsCsv);
    return rows.map((row, idx) => {
      const matricNo = row.matric_no || row.matricNo;
      const email = row.email;
      const name = row.name;
      const level = Number(row.level);
      if (!matricNo || !email || !name || !Number.isInteger(level)) {
        throw new Error(`Invalid student row ${idx + 2}: missing matric_no, email, name, or level`);
      }
      return {
        portalRef: row.portal_ref || `csv-stu-${matricNo}`,
        matricNo,
        email,
        name,
        facultyCode: (row.faculty_code || "GEN").toUpperCase(),
        facultyName: row.faculty_name || "General Faculty",
        departmentCode: (row.department_code || "GEN").toUpperCase(),
        departmentName: row.department_name || "General Studies",
        level,
        photoUrl: row.photo_url || null,
      };
    });
  }

  async getStaff(): Promise<PortalStaffRecord[]> {
    if (!this.bundle.staffCsv) return [];
    const rows = parseCsvRows(this.bundle.staffCsv);
    return rows.map((row, idx) => {
      const staffNo = row.staff_no || row.staffNo;
      const email = row.email;
      const name = row.name;
      const role = (row.role || "lecturer") as PortalStaffRecord["role"];
      if (!staffNo || !email || !name) {
        throw new Error(`Invalid staff row ${idx + 2}: missing staff_no, email, or name`);
      }
      return {
        portalRef: row.portal_ref || `csv-staff-${staffNo}`,
        staffNo,
        email,
        name,
        role,
        facultyCode: row.faculty_code ? row.faculty_code.toUpperCase() : null,
        facultyName: row.faculty_name || null,
        departmentCode: row.department_code ? row.department_code.toUpperCase() : null,
        departmentName: row.department_name || null,
      };
    });
  }

  async getCourses(): Promise<PortalCourseRecord[]> {
    if (!this.bundle.coursesCsv) return [];
    const rows = parseCsvRows(this.bundle.coursesCsv);
    return rows.map((row, idx) => {
      const code = row.code?.toUpperCase();
      const title = row.title;
      const units = Number(row.units);
      const level = Number(row.level || 100);
      if (!code || !title || !Number.isInteger(units)) {
        throw new Error(`Invalid course row ${idx + 2}: missing code, title, or units`);
      }
      return {
        code,
        title,
        units,
        level,
        facultyCode: (row.faculty_code || "GEN").toUpperCase(),
        facultyName: row.faculty_name || "General Faculty",
        departmentCode: (row.department_code || "GEN").toUpperCase(),
        departmentName: row.department_name || "General Studies",
        isGeneral: parseBool(row.is_general),
      };
    });
  }

  async getOfferings(): Promise<PortalOfferingRecord[]> {
    if (!this.bundle.offeringsCsv) return [];
    const rows = parseCsvRows(this.bundle.offeringsCsv);
    return rows.map((row, idx) => {
      const courseCode = row.course_code?.toUpperCase();
      const sessionName = row.session || row.session_name;
      const semesterName = row.semester || row.semester_name;
      if (!courseCode || !sessionName || !semesterName) {
        throw new Error(`Invalid offering row ${idx + 2}: missing course_code, session, or semester`);
      }
      const lecturerStaffNos = (row.lecturer_staff_nos || row.lecturer_staff_no || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        courseCode,
        sessionName,
        semesterName,
        section: row.section || "A",
        lecturerStaffNos,
      };
    });
  }

  async getRegistrations(): Promise<PortalRegistrationRecord[]> {
    if (!this.bundle.registrationsCsv) return [];
    const rows = parseCsvRows(this.bundle.registrationsCsv);
    return rows.map((row, idx) => {
      const matricNo = row.matric_no;
      const courseCode = row.course_code?.toUpperCase();
      const sessionName = row.session || row.session_name;
      const semesterName = row.semester || row.semester_name;
      if (!matricNo || !courseCode || !sessionName || !semesterName) {
        throw new Error(
          `Invalid registration row ${idx + 2}: missing matric_no, course_code, session, or semester`,
        );
      }
      return {
        matricNo,
        courseCode,
        sessionName,
        semesterName,
        section: row.section || "A",
        status: (row.status || "registered") as PortalRegistrationRecord["status"],
        registrationType: (row.registration_type ||
          "normal") as PortalRegistrationRecord["registrationType"],
      };
    });
  }

  async getVenues(): Promise<PortalVenueRecord[]> {
    if (!this.bundle.venuesCsv) return [];
    const rows = parseCsvRows(this.bundle.venuesCsv);
    return rows.map((row, idx) => {
      const name = row.name;
      const building = row.building;
      const capacity = Number(row.capacity);
      if (!name || !building || !Number.isInteger(capacity)) {
        throw new Error(`Invalid venue row ${idx + 2}: missing name, building, or capacity`);
      }
      const networkCidrs = (row.network_cidrs || "")
        .split("|")
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        name,
        building,
        capacity,
        lat: row.lat ? Number(row.lat) : null,
        lng: row.lng ? Number(row.lng) : null,
        toleranceM: row.tolerance_m ? Number(row.tolerance_m) : 50,
        networkCidrs,
      };
    });
  }

  async getSlots(): Promise<PortalSlotRecord[]> {
    if (!this.bundle.slotsCsv) return [];
    const rows = parseCsvRows(this.bundle.slotsCsv);
    return rows.map((row, idx) => {
      if (
        !row.course_code ||
        !row.session ||
        !row.semester ||
        !row.venue_name ||
        !row.lecturer_staff_no ||
        row.weekday === undefined ||
        !row.start_time ||
        !row.end_time
      ) {
        throw new Error(`Invalid timetable slot row ${idx + 2}`);
      }
      return {
        courseCode: row.course_code.toUpperCase(),
        sessionName: row.session,
        semesterName: row.semester,
        section: row.section || "A",
        venueName: row.venue_name,
        lecturerStaffNo: row.lecturer_staff_no,
        weekday: Number(row.weekday),
        startTime: row.start_time,
        endTime: row.end_time,
        validFrom: row.valid_from || "2026-09-01",
        validTo: row.valid_to || "2027-02-28",
      };
    });
  }

  async getPhoto(studentPortalRefOrMatric: string): Promise<PortalPhotoResult> {
    const students = await this.getStudents();
    const match = students.find(
      (s) => s.portalRef === studentPortalRefOrMatric || s.matricNo === studentPortalRefOrMatric,
    );
    return {
      studentPortalRef: match?.portalRef ?? studentPortalRefOrMatric,
      photoUrl: match?.photoUrl ?? null,
      source: this.sourceName,
    };
  }
}
