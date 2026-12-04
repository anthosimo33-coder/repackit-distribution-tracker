import { redirect } from "next/navigation";

// « Ma progression » n'existe plus : ses victoires (badges) et ses paliers sont
// dans Gains. L'adresse reste — favoris, anciens liens — et renvoie là-bas.
export default function ProgressionPage() {
  redirect("/app/gains");
}
