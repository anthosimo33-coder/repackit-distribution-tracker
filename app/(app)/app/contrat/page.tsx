import { redirect } from "next/navigation";

// Page fondue dans « Gains » (axe 5 : une seule page pour l'argent). L'adresse
// reste — favoris, anciens liens, e-mails déjà partis — et renvoie là-bas.
export default function Page() {
  redirect("/app/gains#contrat");
}
