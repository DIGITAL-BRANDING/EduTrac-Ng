import express from "express";
import supabase from "../supabaseClient.js";
import { cleanString } from "../utils/validation.js";

const router = express.Router();

router.post("/track-application", async (req, res) => {
  res.set("Cache-Control", "no-store");
  const ref = cleanString(req.body?.ref_id, 48).toUpperCase();
  const phone = cleanString(req.body?.parent_phone, 40).replace(/\D/g, "");
  const isNewReference = /^STU-[0-9A-F]{32}$/.test(ref);
  const isLegacyReference = /^(?:STU-)?[A-Z0-9]{6,16}$/.test(ref);
  if (!isNewReference && !isLegacyReference) {
    return res.status(400).json({ error: "Enter a valid application reference number." });
  }
  if (phone.length < 10) return res.status(400).json({ error: "Enter the guardian phone number used on the application." });

  const fullSelection = "ref_id,full_name,status,submitted_at,reviewed_at,rejection_reason,gender,date_of_birth,address,parent_name,parent_phone,blood_group,admission_number,photo_url,intended_class_id,intended_level,intended_program,intended_combo,school_id,schools(name,address,lga,state,phone,email,logo_url,school_type),classes:intended_class_id(id,name,level)";
  const safeSelection = "ref_id,full_name,status,submitted_at,reviewed_at,rejection_reason,gender,date_of_birth,address,parent_name,parent_phone,blood_group,admission_number,photo_url,intended_class_id,intended_level,intended_program,school_id,schools(name,address,lga,state,phone,email,logo_url,school_type),classes:intended_class_id(id,name,level)";

  try {
    let { data, error } = await supabase.from("student_applications")
      .select(fullSelection).eq("ref_id", ref).maybeSingle();
    if (!error && !data && isLegacyReference) {
      const alternateRef = ref.startsWith("STU-") ? ref.slice(4) : `STU-${ref}`;
      ({ data, error } = await supabase.from("student_applications")
        .select(fullSelection).eq("ref_id", alternateRef).maybeSingle());
    }
    if (error && /intended_combo/i.test(error.message || "")) {
      ({ data, error } = await supabase.from("student_applications")
        .select(safeSelection).eq("ref_id", ref).maybeSingle());
    }
    if (error) throw error;
    const storedPhone = String(data?.parent_phone || "").replace(/\D/g, "");
    const phoneMatches = storedPhone.length >= 10 &&
      (storedPhone === phone || storedPhone.slice(-10) === phone.slice(-10));
    if (!data || !phoneMatches) return res.status(404).json({ error: "No application matched those details. Check the reference and guardian phone number." });

    delete data.parent_phone;
    return res.json({ application: data });
  } catch (error) {
    console.error("[/api/track-application]", error);
    return res.status(500).json({ error: "Application status is temporarily unavailable. Please try again later." });
  }
});

export default router;
