import path from "path";
import { describe, it, expect } from "vitest";
import { parseCsvRows } from "@/lib/portal/csv-parser";
import { CsvPortalAdapter } from "@/lib/portal/csv-adapter";

describe("CSV parser", () => {
  it("parses quoted commas, escaped quotes, and CRLF line endings", () => {
    const csv =
      'code,title,units\r\nCSC101,"Intro to CS, Algorithms & ""Logic""",3\r\nGST101,Use of English,2\r\n';
    const rows = parseCsvRows(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      code: "CSC101",
      title: 'Intro to CS, Algorithms & "Logic"',
      units: "3",
    });
  });
});

describe("CsvPortalAdapter (PortalAdapter interface)", () => {
  it("loads the Trinity University 220-student pilot dataset cleanly", async () => {
    const adapter = CsvPortalAdapter.fromDirectory(
      path.resolve(process.cwd(), "seeds/trinity-pilot-dataset"),
    );

    const [students, courses, registrations, offerings] = await Promise.all([
      adapter.getStudents(),
      adapter.getCourses(),
      adapter.getRegistrations(),
      adapter.getOfferings(),
    ]);

    expect(students.length).toBeGreaterThanOrEqual(200);
    expect(students.length).toBe(220);

    const studentDepts = new Set(students.map((s) => s.departmentCode));
    expect(studentDepts.size).toBe(5);
    expect([...studentDepts].sort()).toEqual(["ACC", "BUS", "CSC", "MCB", "MCM"]);

    expect(courses.some((c) => c.code === "GST101" && c.isGeneral)).toBe(true);
    expect(registrations.some((r) => r.registrationType === "carryover")).toBe(true);
    expect(offerings.some((o) => o.courseCode === "CSC201" && o.lecturerStaffNos.length === 2)).toBe(
      true,
    );

    const photo = await adapter.getPhoto("TU/2023/CSC/0042");
    expect(photo.photoUrl).toContain("tu-portal-stu-001");
  });

  it("throws a clear validation error on malformed CSV rows", async () => {
    const adapter = new CsvPortalAdapter({
      studentsCsv: "matric_no,email,name,level\nTU/2026/CSC/0001,bad@tu.edu,,not-a-number\n",
    });
    await expect(adapter.getStudents()).rejects.toThrow(/Invalid student row 2/);
  });
});
