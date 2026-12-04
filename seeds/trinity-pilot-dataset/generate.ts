import fs from "fs";
import path from "path";

const OUTPUT_DIR = path.resolve(process.cwd(), "seeds/trinity-pilot-dataset");

const FIRST_NAMES = [
  "Adaeze", "Tunde", "Chidinma", "Ibrahim", "Folasade", "Emeka", "Zainab", "Oluwaseun",
  "Ngozi", "Babatunde", "Chiamaka", "Yusuf", "Temitope", "Kelechi", "Amina", "Damilola",
  "Ifunanya", "Olamide", "Chukwudi", "Rukayat", "Ayomide", "Nneka", "Sadiq", "Funmilayo",
  "Uchenna", "Kehinde", "Mariam", "Segun", "Onyinye", "Femi", "Hauwa", "Tochukwu",
];

const LAST_NAMES = [
  "Okafor", "Adeyemi", "Nwosu", "Balogun", "Akinola", "Eze", "Abubakar", "Ogunleye",
  "Okonkwo", "Bamidele", "Ibe", "Suleiman", "Ajayi", "Chukwu", "Danladi", "Fashola",
  "Nwachukwu", "Adebayo", "Umeh", "Lawal", "Ojo", "Obi", "Garba", "Alabi",
  "Onyeka", "Coker", "Musa", "Bello", "Kalu", "Adesina",
];

const DEPARTMENTS = [
  {
    code: "CSC",
    name: "Computer Science",
    facultyCode: "FBAS",
    facultyName: "Faculty of Basic and Applied Sciences",
    hodStaffNo: "TU/STAFF/CSC/002",
    hodName: "Prof. Ngozi Eze",
    hodEmail: "hod.csc@trinityuniversity.edu.ng",
    hodPortalRef: "tu-portal-hod-001",
    lecturers: [
      { staffNo: "TU/STAFF/CSC/014", name: "Dr. Ibrahim Balogun", email: "dr.balogun@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-001" },
      { staffNo: "TU/STAFF/CSC/019", name: "Dr. Olufemi Adebayo", email: "dr.adebayo@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-002" },
    ],
  },
  {
    code: "MCB",
    name: "Microbiology",
    facultyCode: "FBAS",
    facultyName: "Faculty of Basic and Applied Sciences",
    hodStaffNo: "TU/STAFF/MCB/001",
    hodName: "Prof. Amina Danladi",
    hodEmail: "hod.mcb@trinityuniversity.edu.ng",
    hodPortalRef: "tu-portal-hod-002",
    lecturers: [
      { staffNo: "TU/STAFF/MCB/011", name: "Dr. Chidinma Okonkwo", email: "dr.okonkwo@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-003" },
    ],
  },
  {
    code: "BUS",
    name: "Business Administration",
    facultyCode: "FAMSS",
    facultyName: "Faculty of Arts, Management and Social Sciences",
    hodStaffNo: "TU/STAFF/BUS/001",
    hodName: "Dr. Babatunde Fashola-Ojo",
    hodEmail: "hod.bus@trinityuniversity.edu.ng",
    hodPortalRef: "tu-portal-hod-003",
    lecturers: [
      { staffNo: "TU/STAFF/BUS/012", name: "Mr. Segun Ogunleye", email: "s.ogunleye@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-004" },
    ],
  },
  {
    code: "ACC",
    name: "Accounting",
    facultyCode: "FAMSS",
    facultyName: "Faculty of Arts, Management and Social Sciences",
    hodStaffNo: "TU/STAFF/ACC/001",
    hodName: "Prof. Funmilayo Akinola",
    hodEmail: "hod.acc@trinityuniversity.edu.ng",
    hodPortalRef: "tu-portal-hod-004",
    lecturers: [
      { staffNo: "TU/STAFF/ACC/015", name: "Dr. Kelechi Nwachukwu", email: "k.nwachukwu@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-005" },
    ],
  },
  {
    code: "MCM",
    name: "Mass Communication",
    facultyCode: "FAMSS",
    facultyName: "Faculty of Arts, Management and Social Sciences",
    hodStaffNo: "TU/STAFF/MCM/001",
    hodName: "Dr. Folashade Coker",
    hodEmail: "hod.mcm@trinityuniversity.edu.ng",
    hodPortalRef: "tu-portal-hod-005",
    lecturers: [
      { staffNo: "TU/STAFF/MCM/016", name: "Mrs. Zainab Suleiman", email: "z.suleiman@trinityuniversity.edu.ng", portalRef: "tu-portal-lec-006" },
    ],
  },
] as const;

const SESSION = "2026/2027";
const SEMESTER = "First";

function csvEscape(value: string | number | boolean): string {
  const s = String(value);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function toCsv(headers: string[], rows: Array<Array<string | number | boolean>>): string {
  return [
    headers.join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ].join("\n") + "\n";
}

function generate() {
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });

  // 1. Staff CSV
  const staffRows: Array<Array<string | number | boolean>> = [
    ["tu-portal-adm-001", "TU/STAFF/REG/001", "registrar@trinityuniversity.edu.ng", "Registrar Office (Admin)", "admin", "", "", "", ""],
    ["tu-portal-aud-001", "TU/STAFF/AUD/001", "auditor@trinityuniversity.edu.ng", "Internal Auditor", "auditor", "", "", "", ""],
    ["tu-portal-lec-gst", "TU/STAFF/GST/005", "dr.obi@trinityuniversity.edu.ng", "Dr. Emeka Obi", "lecturer", "FGS", "Directorate of General Studies", "GST", "General Studies"],
  ];

  for (const d of DEPARTMENTS) {
    staffRows.push([
      d.hodPortalRef,
      d.hodStaffNo,
      d.hodEmail,
      d.hodName,
      "hod",
      d.facultyCode,
      d.facultyName,
      d.code,
      d.name,
    ]);
    for (const l of d.lecturers) {
      staffRows.push([
        l.portalRef,
        l.staffNo,
        l.email,
        l.name,
        "lecturer",
        d.facultyCode,
        d.facultyName,
        d.code,
        d.name,
      ]);
    }
  }

  // 2. Students CSV (5 departments x 4 levels x 11 students = 220 students)
  const studentRows: Array<Array<string | number | boolean>> = [];
  const studentsMeta: Array<{ matricNo: string; deptCode: string; level: number; idxInCohort: number }> = [];

  let globalCounter = 1;
  for (const dept of DEPARTMENTS) {
    for (const level of [100, 200, 300, 400]) {
      const admitYear = 2026 - (level / 100 - 1); // 100L -> 2026, 200L -> 2025, 300L -> 2024, 400L -> 2023
      for (let i = 1; i <= 11; i++) {
        // Align two known Mock SSO students cleanly
        let matricNo: string;
        let name: string;
        let email: string;
        let portalRef: string;

        if (dept.code === "CSC" && level === 300 && i === 1) {
          matricNo = "TU/2023/CSC/0042";
          name = "Adaeze Okafor";
          email = "adaeze.okafor@trinityuniversity.edu.ng";
          portalRef = "tu-portal-stu-001";
        } else if (dept.code === "BUS" && level === 200 && i === 1) {
          matricNo = "TU/2024/BUS/0118";
          name = "Tunde Adeyemi";
          email = "tunde.adeyemi@trinityuniversity.edu.ng";
          portalRef = "tu-portal-stu-002";
        } else {
          const seq = String(1000 + globalCounter).padStart(4, "0");
          const fn = FIRST_NAMES[(globalCounter * 7) % FIRST_NAMES.length]!;
          const ln = LAST_NAMES[(globalCounter * 11) % LAST_NAMES.length]!;
          matricNo = `TU/${admitYear}/${dept.code}/${seq}`;
          name = `${fn} ${ln}`;
          email = `${fn.toLowerCase()}.${ln.toLowerCase()}.${seq}@student.trinityuniversity.edu.ng`;
          portalRef = `tu-portal-stu-${seq}`;
        }

        studentRows.push([
          portalRef,
          matricNo,
          email,
          name,
          dept.facultyCode,
          dept.facultyName,
          dept.code,
          dept.name,
          level,
          `https://portal.trinityuniversity.edu.ng/photos/${encodeURIComponent(portalRef)}.jpg`,
        ]);
        studentsMeta.push({ matricNo, deptCode: dept.code, level, idxInCohort: i });
        globalCounter++;
      }
    }
  }

  // 3. Courses CSV (20 departmental + 2 general GST courses)
  const courseRows: Array<Array<string | number | boolean>> = [
    ["GST101", "Use of English and Communication Skills", 2, 100, "FGS", "Directorate of General Studies", "GST", "General Studies", true],
    ["GST201", "Nigerian Peoples, Culture and Entrepreneurship", 2, 200, "FGS", "Directorate of General Studies", "GST", "General Studies", true],
  ];

  const courseTitles: Record<string, Record<number, string>> = {
    CSC: {
      100: "Introduction to Computer Science",
      200: "Data Structures and Algorithms",
      300: "Operating Systems and Concurrency",
      400: "Software Engineering and Architecture",
    },
    MCB: {
      100: "General Microbiology I",
      200: "Microbial Physiology and Metabolism",
      300: "Medical Microbiology",
      400: "Industrial and Food Microbiology",
    },
    BUS: {
      100: "Principles of Management",
      200: "Organizational Behaviour",
      300: "Operations and Supply Chain Management",
      400: "Strategic Management",
    },
    ACC: {
      100: "Introduction to Financial Accounting",
      200: "Cost and Management Accounting",
      300: "Auditing and Assurance Services",
      400: "Corporate Reporting and IFRS",
    },
    MCM: {
      100: "Introduction to Mass Communication",
      200: "News Writing and Reporting",
      300: "Broadcast Production Techniques",
      400: "Media Law, Ethics and Policy",
    },
  };

  for (const d of DEPARTMENTS) {
    for (const level of [100, 200, 300, 400]) {
      const code = `${d.code}${level + 1}`;
      courseRows.push([
        code,
        courseTitles[d.code]![level]!,
        3,
        level,
        d.facultyCode,
        d.facultyName,
        d.code,
        d.name,
        false,
      ]);
    }
  }

  // 4. Offerings CSV (team-teaching on CSC201 with 2 lecturers!)
  const offeringRows: Array<Array<string | number | boolean>> = [
    ["GST101", SESSION, SEMESTER, "A", "TU/STAFF/GST/005"],
    ["GST201", SESSION, SEMESTER, "A", "TU/STAFF/GST/005"],
  ];

  for (const d of DEPARTMENTS) {
    for (const level of [100, 200, 300, 400]) {
      const code = `${d.code}${level + 1}`;
      const lecturers =
        code === "CSC201"
          ? "TU/STAFF/CSC/014|TU/STAFF/CSC/019"
          : d.lecturers[0]!.staffNo;
      offeringRows.push([code, SESSION, SEMESTER, "A", lecturers]);
    }
  }

  // 5. Registrations CSV (Normal + General GST + Carryovers!)
  const regRows: Array<Array<string | number | boolean>> = [];

  for (const st of studentsMeta) {
    // Primary departmental course for their level
    const primaryCode = `${st.deptCode}${st.level + 1}`;
    regRows.push([st.matricNo, primaryCode, SESSION, SEMESTER, "A", "registered", "normal"]);

    // General courses (100L -> GST101, 200L -> GST201)
    if (st.level === 100) {
      regRows.push([st.matricNo, "GST101", SESSION, SEMESTER, "A", "registered", "general"]);
    }
    if (st.level === 200) {
      regRows.push([st.matricNo, "GST201", SESSION, SEMESTER, "A", "registered", "general"]);
    }

    // Carryover students: first 2 students of every 300L cohort retake their 100L course;
    // first 2 students of every 400L cohort retake their 200L course;
    // student #3 of every 300L cohort retakes GST201 (cross-dept carryover!).
    if (st.level === 300 && st.idxInCohort <= 2) {
      regRows.push([st.matricNo, `${st.deptCode}101`, SESSION, SEMESTER, "A", "registered", "carryover"]);
    }
    if (st.level === 400 && st.idxInCohort <= 2) {
      regRows.push([st.matricNo, `${st.deptCode}201`, SESSION, SEMESTER, "A", "registered", "carryover"]);
    }
    if (st.level === 300 && st.idxInCohort === 3) {
      regRows.push([st.matricNo, "GST201", SESSION, SEMESTER, "A", "registered", "carryover"]);
    }
  }

  // 6. Venues CSV (Trinity University Yaba campus rooms)
  const venueRows: Array<Array<string | number | boolean>> = [
    ["Main Auditorium (Hall A)", "Central Academic Block", 350, 6.5095, 3.3711, 50, "10.20.1.0/24"],
    ["ICT Lab 1", "Science & Computing Wing", 90, 6.5096, 3.3713, 50, "10.20.2.0/24"],
    ["Science Block Room 201", "Science & Computing Wing", 120, 6.5097, 3.3712, 50, "10.20.3.0/24"],
    ["Management Wing Room 104", "Management & Social Sciences Block", 120, 6.5094, 3.3710, 50, "10.20.4.0/24"],
    ["Mass Comm Studio Hall", "Media & Arts Wing", 100, 6.5093, 3.3709, 50, "10.20.5.0/24"],
    ["General Studies Theatre", "Central Academic Block", 250, 6.5095, 3.3712, 50, "10.20.6.0/24"],
  ];

  // 7. Timetable Slots CSV (Mon=1 .. Fri=5, avoiding evenings and Wed 15:00-18:00 sports time)
  const slotRows: Array<Array<string | number | boolean>> = [
    ["GST101", SESSION, SEMESTER, "A", "Main Auditorium (Hall A)", "TU/STAFF/GST/005", 1, "08:00", "10:00", "2026-09-01", "2027-02-28"],
    ["GST201", SESSION, SEMESTER, "A", "General Studies Theatre", "TU/STAFF/GST/005", 2, "08:00", "10:00", "2026-09-01", "2027-02-28"],
    ["CSC101", SESSION, SEMESTER, "A", "ICT Lab 1", "TU/STAFF/CSC/014", 1, "10:00", "12:00", "2026-09-01", "2027-02-28"],
    ["CSC201", SESSION, SEMESTER, "A", "ICT Lab 1", "TU/STAFF/CSC/014", 2, "10:00", "12:00", "2026-09-01", "2027-02-28"],
    ["CSC301", SESSION, SEMESTER, "A", "Science Block Room 201", "TU/STAFF/CSC/014", 3, "09:00", "11:00", "2026-09-01", "2027-02-28"],
    ["CSC401", SESSION, SEMESTER, "A", "ICT Lab 1", "TU/STAFF/CSC/019", 4, "10:00", "12:00", "2026-09-01", "2027-02-28"],
    ["MCB101", SESSION, SEMESTER, "A", "Science Block Room 201", "TU/STAFF/MCB/011", 1, "12:00", "14:00", "2026-09-01", "2027-02-28"],
    ["MCB201", SESSION, SEMESTER, "A", "Science Block Room 201", "TU/STAFF/MCB/011", 4, "12:00", "14:00", "2026-09-01", "2027-02-28"],
    ["BUS101", SESSION, SEMESTER, "A", "Management Wing Room 104", "TU/STAFF/BUS/012", 2, "12:00", "14:00", "2026-09-01", "2027-02-28"],
    ["ACC101", SESSION, SEMESTER, "A", "Management Wing Room 104", "TU/STAFF/ACC/015", 3, "11:00", "13:00", "2026-09-01", "2027-02-28"],
    ["MCM101", SESSION, SEMESTER, "A", "Mass Comm Studio Hall", "TU/STAFF/MCM/016", 5, "09:00", "11:00", "2026-09-01", "2027-02-28"],
  ];

  fs.writeFileSync(
    path.join(OUTPUT_DIR, "staff.csv"),
    toCsv(
      ["portal_ref", "staff_no", "email", "name", "role", "faculty_code", "faculty_name", "department_code", "department_name"],
      staffRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "students.csv"),
    toCsv(
      ["portal_ref", "matric_no", "email", "name", "faculty_code", "faculty_name", "department_code", "department_name", "level", "photo_url"],
      studentRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "courses.csv"),
    toCsv(
      ["code", "title", "units", "level", "faculty_code", "faculty_name", "department_code", "department_name", "is_general"],
      courseRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "offerings.csv"),
    toCsv(
      ["course_code", "session", "semester", "section", "lecturer_staff_nos"],
      offeringRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "registrations.csv"),
    toCsv(
      ["matric_no", "course_code", "session", "semester", "section", "status", "registration_type"],
      regRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "venues.csv"),
    toCsv(
      ["name", "building", "capacity", "lat", "lng", "tolerance_m", "network_cidrs"],
      venueRows,
    ),
  );
  fs.writeFileSync(
    path.join(OUTPUT_DIR, "timetable_slots.csv"),
    toCsv(
      ["course_code", "session", "semester", "section", "venue_name", "lecturer_staff_no", "weekday", "start_time", "end_time", "valid_from", "valid_to"],
      slotRows,
    ),
  );

  console.log(
    `Generated Trinity University pilot dataset in ${OUTPUT_DIR}: ${studentRows.length} students, ${staffRows.length} staff, ${courseRows.length} courses, ${offeringRows.length} offerings, ${regRows.length} registrations, ${venueRows.length} venues, ${slotRows.length} slots.`,
  );
}

generate();
