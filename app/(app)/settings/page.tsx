// /settings has no page of its own: open the first section.
import { redirect } from "next/navigation";

export default function SettingsIndex() {
  redirect("/settings/general");
}
