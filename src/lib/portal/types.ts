import type { UserRole } from "@/lib/auth/types";

export interface PortalStudentRecord {
  portalRef: string;
  matricNo: string;
  email: string;
  name: string;
  facultyCode: string;
  facultyName: string;
  departmentCode: string;
  departmentName: string;
  level: number;
  photoUrl?: string | null;
}

export interface PortalStaffRecord {
  portalRef: string;
  staffNo: string;
  email: string;
  name: string;
  role: Extract<UserRole, "lecturer" | "hod" | "admin" | "auditor">;
  facultyCode?: string | null;
  facultyName?: string | null;
  departmentCode?: string | null;
  departmentName?: string | null;
}

export interface PortalCourseRecord {
  code: string;
  title: string;
  units: number;
  level: number;
  facultyCode: string;
  facultyName: string;
  departmentCode: string;
  departmentName: string;
  isGeneral: boolean;
}

export interface PortalOfferingRecord {
  courseCode: string;
  sessionName: string;
  semesterName: string;
  section: string;
  lecturerStaffNos: string[];
}

export interface PortalRegistrationRecord {
  matricNo: string;
  courseCode: string;
  sessionName: string;
  semesterName: string;
  section: string;
  status: "registered" | "dropped" | "deferred";
  registrationType: "normal" | "carryover" | "elective" | "general";
}

export interface PortalVenueRecord {
  name: string;
  building: string;
  capacity: number;
  lat?: number | null;
  lng?: number | null;
  toleranceM: number;
  networkCidrs: string[];
}

export interface PortalSlotRecord {
  courseCode: string;
  sessionName: string;
  semesterName: string;
  section: string;
  venueName: string;
  lecturerStaffNo: string;
  weekday: number;
  startTime: string;
  endTime: string;
  validFrom: string;
  validTo: string;
}

export interface PortalPhotoResult {
  studentPortalRef: string;
  photoUrl: string | null;
  source: string;
}

/**
 * Specification Section 14: Portal integration boundary.
 * Mock CSV adapter in v1; swappable for the live university portal API later.
 */
export interface PortalAdapter {
  readonly sourceName: string;
  getStudents(): Promise<PortalStudentRecord[]>;
  getCourses(): Promise<PortalCourseRecord[]>;
  getRegistrations(): Promise<PortalRegistrationRecord[]>;
  getPhoto(studentPortalRefOrMatric: string): Promise<PortalPhotoResult>;
  getStaff?(): Promise<PortalStaffRecord[]>;
  getOfferings?(): Promise<PortalOfferingRecord[]>;
  getVenues?(): Promise<PortalVenueRecord[]>;
  getSlots?(): Promise<PortalSlotRecord[]>;
}
