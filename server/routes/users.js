import express from "express";
import supabase from "../supabaseClient.js";
import { getAuthUser, getUserById, requireRole } from "../utils/auth.js";
import { cleanString, isUuid } from "../utils/validation.js";

const router = express.Router();
const SCHOOL_ROLES = new Set([
  "admin", "teacher", "parent", "exam_officer", "vp_academic",
  "vp_admin", "registrar", "bursary", "accountant",
]);

router.post("/create-staff", async (req, res) => {
  const auth = await requireRole(supabase, req, ["admin"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (!auth.user.school_id) return res.status(403).json({ error: "Your account is not linked to a school" });

  const full_name = cleanString(req.body?.full_name, 160);
  const email = cleanString(req.body?.email, 254).toLowerCase();
  const phone = cleanString(req.body?.phone, 40) || null;
  const role = req.body?.role;
  const roles = normalizeRoles(role, req.body?.roles);
  if (!full_name || !isEmail(email) || !roles) {
    return res.status(400).json({ error: "Enter a valid name, email, and school role" });
  }

  try {
    const { data: created, error: authError } = await inviteUser(email, {
      full_name,
      school_id: auth.user.school_id,
      role,
    });
    if (authError) {
      const status = /already|registered|exists/i.test(authError.message) ? 409 : 400;
      return res.status(status).json({ error: status === 409 ? "An account already uses this email" : authError.message });
    }
    if (!created?.user?.id) throw new Error("Account creation did not return a user ID");

    const { data: profile, error: profileError } = await supabase.from("users").insert({
      id: created.user.id,
      school_id: auth.user.school_id,
      full_name,
      email,
      phone,
      role,
      roles,
      is_active: true,
      must_change_password: true,
    }).select("id,full_name,email,phone,role,roles,is_active,photo_url,created_at").single();

    if (profileError) {
      await supabase.auth.admin.deleteUser(created.user.id);
      throw profileError;
    }
    await writeAudit({ actor_id: auth.user.id, action: "staff_created", target_id: profile.id,
      target_type: "user", meta: { school_id: auth.user.school_id, role } });
    return res.status(201).json({ user: profile });
  } catch (error) {
    console.error("[/api/create-staff]", error);
    return res.status(500).json({ error: "Could not create staff account. Please try again." });
  }
});

router.post("/link-parent-students", async (req, res) => {
  const auth = await requireRole(supabase, req, ["admin"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (!auth.user.school_id) return res.status(403).json({ error: "Your account is not linked to a school" });

  const parent_id = req.body?.parent_id;
  const requested = Array.isArray(req.body?.student_ids) ? req.body.student_ids : [];
  const student_ids = [...new Set(requested)];
  const relationship = ["father", "mother", "guardian", "other"].includes(req.body?.relationship)
    ? req.body.relationship : "guardian";
  if (!isUuid(parent_id) || !student_ids.length || student_ids.length > 50 || !student_ids.every(isUuid)) {
    return res.status(400).json({ error: "Select a parent and between 1 and 50 valid students" });
  }

  const parent = await getUserById(supabase, parent_id);
  if (!parent || parent.role !== "parent" || parent.school_id !== auth.user.school_id) {
    return res.status(404).json({ error: "Parent account not found in your school" });
  }

  const { data: students, error: studentsError } = await supabase.from("students")
    .select("id").eq("school_id", auth.user.school_id).in("id", student_ids);
  if (studentsError) {
    console.error("[/api/link-parent-students] student validation failed", studentsError);
    return res.status(500).json({ error: "Could not verify the selected students" });
  }
  if ((students || []).length !== student_ids.length) {
    return res.status(400).json({ error: "Every selected student must belong to your school" });
  }

  const { data: existing, error: existingError } = await supabase.from("parent_students")
    .select("student_id").eq("school_id", auth.user.school_id).eq("parent_id", parent_id).in("student_id", student_ids);
  if (existingError) {
    console.error("[/api/link-parent-students] existing links lookup failed", existingError);
    return res.status(500).json({ error: "Could not load the current parent links" });
  }

  const alreadyLinked = new Set((existing || []).map(link => link.student_id));
  const rows = student_ids.filter(id => !alreadyLinked.has(id)).map(student_id => ({
    school_id: auth.user.school_id, parent_id, student_id, relationship,
  }));
  if (rows.length) {
    const { error: linkError } = await supabase.from("parent_students").insert(rows);
    if (linkError) {
      console.error("[/api/link-parent-students] insert failed", linkError);
      return res.status(500).json({ error: "Parent account was saved, but child links could not be completed" });
    }
  }

  await writeAudit({ actor_id: auth.user.id, action: "parent_students_linked", target_id: parent_id,
    target_type: "parent", meta: { school_id: auth.user.school_id, linked_count: rows.length } });
  return res.json({ linked_count: rows.length, already_linked_count: alreadyLinked.size });
});

router.post("/update-staff", async (req, res) => {
  const auth = await requireRole(supabase, req, ["admin"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  if (!auth.user.school_id) return res.status(403).json({ error: "Your account is not linked to a school" });

  const body = req.body || {};
  const { user_id } = body;
  if (!isUuid(user_id)) return res.status(400).json({ error: "A valid user_id is required" });
  const target = await getUserById(supabase, user_id);
  if (!target) return res.status(404).json({ error: "Staff account not found" });
  if (target.role === "saas_owner" || target.school_id !== auth.user.school_id) {
    return res.status(403).json({ error: "You can only update staff in your school" });
  }

  const patch = {};
  if (Object.hasOwn(body, "full_name")) {
    patch.full_name = cleanString(body.full_name, 160);
    if (!patch.full_name) return res.status(400).json({ error: "Full name is required" });
  }
  if (Object.hasOwn(body, "phone")) patch.phone = cleanString(body.phone, 40) || null;
  if (Object.hasOwn(body, "photo_url")) {
    const photo = cleanString(body.photo_url, 1000);
    if (photo && !/^https:\/\//i.test(photo)) return res.status(400).json({ error: "Photo URL must use HTTPS" });
    patch.photo_url = photo || null;
  }
  if (Object.hasOwn(body, "role") || Object.hasOwn(body, "roles")) {
    const role = body.role ?? target.role;
    const roles = normalizeRoles(role, body.roles ?? target.roles);
    if (!roles) return res.status(400).json({ error: "One or more selected roles are not allowed" });
    patch.role = role;
    patch.roles = roles;
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: "No supported staff changes were provided" });

  const { data, error } = await supabase.from("users").update(patch)
    .eq("id", user_id).eq("school_id", auth.user.school_id)
    .select("id,full_name,email,phone,role,roles,is_active,photo_url,created_at").maybeSingle();
  if (error) {
    console.error("[/api/update-staff]", error);
    return res.status(500).json({ error: "Could not update staff details" });
  }
  if (!data) return res.status(404).json({ error: "Staff account not found in your school" });
  await writeAudit({ actor_id: auth.user.id, action: "staff_updated", target_id: user_id,
    target_type: "user", meta: {
      school_id: auth.user.school_id,
      changed_fields: Object.keys(patch),
      ...(patch.role ? { previous_role: target.role, new_role: patch.role } : {}),
    } });
  return res.json({ user: data });
});

router.post("/set-user-status", async (req, res) => {
  const auth = await requireRole(supabase, req, ["admin", "saas_owner"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const { user_id, is_active } = req.body || {};
  if (!isUuid(user_id) || typeof is_active !== "boolean") {
    return res.status(400).json({ error: "Valid user_id and boolean is_active are required" });
  }
  if (user_id === auth.user.id && !is_active) return res.status(400).json({ error: "You cannot deactivate your own account" });
  const target = await getUserById(supabase, user_id);
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.role === "saas_owner") return res.status(403).json({ error: "SaaS owner accounts cannot be changed here" });
  if (auth.user.role === "admin" && (!auth.user.school_id || target.school_id !== auth.user.school_id)) {
    return res.status(403).json({ error: "You can only change users in your school" });
  }
  if (!target.school_id) return res.status(403).json({ error: "This platform account cannot be changed here" });

  const { error } = await supabase.from("users").update({ is_active }).eq("id", user_id).eq("school_id", target.school_id);
  if (error) {
    console.error("[/api/set-user-status]", error);
    return res.status(500).json({ error: "Could not update account status" });
  }
  await writeAudit({ actor_id: auth.user.id, action: is_active ? "user_activated" : "user_deactivated",
    target_id: user_id, target_type: "user", meta: { school_id: target.school_id } });
  return res.json({ success: true, user_id, is_active });
});

router.post("/complete-password-change", async (req, res) => {
  const auth = await getAuthUser(supabase, req);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const { error } = await supabase.from("users").update({ must_change_password: false }).eq("id", auth.user.id);
  if (error) {
    console.error("[/api/complete-password-change]", error);
    return res.status(500).json({ error: "Password changed, but account setup could not be completed. Please contact your school administrator." });
  }
  return res.json({ success: true });
});

router.post("/require-password-change", async (req, res) => {
  const auth = await requireRole(supabase, req, ["admin", "saas_owner"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const user_id = req.body?.user_id;
  if (!isUuid(user_id)) return res.status(400).json({ error: "A valid user_id is required" });
  const target = await getUserById(supabase, user_id);
  if (!target) return res.status(404).json({ error: "User not found" });
  if (target.role === "saas_owner") return res.status(403).json({ error: "Platform owner accounts cannot be reset here" });
  if (auth.user.role === "admin" && (!auth.user.school_id || target.school_id !== auth.user.school_id)) {
    return res.status(403).json({ error: "You can only change users in your school" });
  }
  const { error } = await supabase.from("users").update({ must_change_password: true }).eq("id", user_id);
  if (error) {
    console.error("[/api/require-password-change]", error);
    return res.status(500).json({ error: "Password reset succeeded, but the next-login password requirement could not be saved" });
  }
  await writeAudit({ actor_id: auth.user.id, action: "password_change_required", target_id: user_id,
    target_type: "user", meta: { school_id: target.school_id } });
  return res.json({ success: true });
});

router.post("/create-platform-user", async (req, res) => {
  const auth = await requireRole(supabase, req, ["saas_owner"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const full_name = cleanString(req.body?.full_name, 160);
  const email = cleanString(req.body?.email, 254).toLowerCase();
  const phone = cleanString(req.body?.phone, 40) || null;
  if (!full_name || !isEmail(email)) {
    return res.status(400).json({ error: "Enter a valid name and email" });
  }
  let createdId;
  try {
    const { data: created, error: authError } = await inviteUser(email, { full_name, role: "saas_owner" });
    if (authError) {
      const status = /already|registered|exists/i.test(authError.message) ? 409 : 400;
      return res.status(status).json({ error: status === 409 ? "An account already uses this email" : authError.message });
    }
    createdId = created?.user?.id;
    if (!createdId) throw new Error("Account creation did not return a user ID");
    const { data: profile, error: profileError } = await supabase.from("users").insert({
      id: createdId, full_name, email, phone, role: "saas_owner", roles: ["saas_owner"],
      school_id: null, is_active: true, must_change_password: true,
    }).select("id,full_name,email,phone,role,is_active,created_at").single();
    if (profileError) throw profileError;
    await writeAudit({ actor_id: auth.user.id, action: "platform_user_created", target_id: profile.id,
      target_type: "user", meta: { role: "saas_owner" } });
    return res.status(201).json({ user: profile });
  } catch (error) {
    if (createdId) await supabase.auth.admin.deleteUser(createdId);
    console.error("[/api/create-platform-user]", error);
    return res.status(500).json({ error: "Could not create platform account. Please try again." });
  }
});

router.post("/create-school-admin", async (req, res) => {
  const auth = await requireRole(supabase, req, ["saas_owner"]);
  if (auth.error) return res.status(auth.status).json({ error: auth.error });
  const { school_id } = req.body || {};
  const full_name = cleanString(req.body?.full_name, 160);
  const email = cleanString(req.body?.email, 254).toLowerCase();
  const phone = cleanString(req.body?.phone, 40) || null;
  if (!isUuid(school_id) || !full_name || !isEmail(email)) {
    return res.status(400).json({ error: "Valid school, admin name, and email are required" });
  }
  const { data: school, error: schoolError } = await supabase.from("schools")
    .select("id,name").eq("id", school_id).maybeSingle();
  if (schoolError || !school) return res.status(404).json({ error: "School not found" });

  let authUserId;
  try {
    const { data: invited, error: inviteError } = await inviteUser(email, {
      full_name, school_id, role: "admin",
    });
    if (inviteError) {
      const status = /already|registered|exists/i.test(inviteError.message) ? 409 : 400;
      return res.status(status).json({ error: status === 409 ? "An account already uses this email" : inviteError.message });
    }
    authUserId = invited?.user?.id;
    if (!authUserId) throw new Error("Invitation did not return a user ID");

    const { data: profile, error: profileError } = await supabase.from("users").insert({
      id: authUserId, school_id, full_name, email, phone, role: "admin",
      roles: ["admin"], is_active: true, must_change_password: true,
    }).select("id,full_name,email,phone,role,school_id,is_active,created_at").single();
    if (profileError) throw profileError;
    await writeAudit({ actor_id: auth.user.id, action: "school_admin_invited", target_id: profile.id,
      target_type: "user", meta: { school_id, school_name: school.name } });
    return res.status(201).json({ user: profile });
  } catch (error) {
    if (authUserId) await supabase.auth.admin.deleteUser(authUserId);
    console.error("[/api/create-school-admin]", error);
    return res.status(500).json({ error: "School was created, but the admin invitation could not be completed." });
  }
});

function normalizeRoles(role, requested) {
  if (typeof role !== "string" || !SCHOOL_ROLES.has(role)) return null;
  const values = Array.isArray(requested) ? requested : [role];
  const roles = [...new Set([role, ...values])];
  return roles.length <= SCHOOL_ROLES.size && roles.every((value) => typeof value === "string" && SCHOOL_ROLES.has(value))
    ? roles : null;
}

function isEmail(value) {
  return typeof value === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function inviteUser(email, metadata) {
  const origin = (process.env.CLIENT_URL || process.env.CLIENT_ORIGIN || "").split(",")[0].trim().replace(/\/$/, "");
  const options = { data: metadata };
  if (origin) options.redirectTo = `${origin}/reset-password.html`;
  return supabase.auth.admin.inviteUserByEmail(email, options);
}

async function writeAudit(entry) {
  const { error } = await supabase.from("saas_audit_log").insert([entry]);
  if (error) console.warn("[user admin] Audit log skipped:", error.message || error);
}

export default router;
