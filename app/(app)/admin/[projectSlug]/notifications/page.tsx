"use client";

import { NotificationSettings } from "@/components/admin/NotificationSettings";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { PermissionGate } from "@/components/project/PermissionGate";

/**
 * Configuration des notifications hors-app du projet (canal, destinataire,
 * bascule par événement). Écran mince : toute la logique est dans le composant.
 */
function NotificationsPageContenu() {
  return (
    <div className="main">
      <AdminPageHeader
        title="Notifications"
        subtitle="Ce que Jarvia t'envoie sur Telegram, et à qui. Réglable sans redéploiement, et propre à ce projet."
      />
      <NotificationSettings />
    </div>
  );
}

/**
 * Garde d'écran : notifications.manage. Le menu ne propose plus cette page à qui n'a pas le
 * bloc, mais son URL répond toujours — sans cette enveloppe, y arriver par un
 * favori déclenche les queries de la page, qui lèvent, et on lit une erreur
 * technique au lieu d'une phrase.
 *
 * ⚠️ Ce n'est PAS la barrière : le serveur refuse déjà chaque appel.
 */
export default function NotificationsPage() {
  return (
    <PermissionGate bloc="notifications.manage">
      <NotificationsPageContenu />
    </PermissionGate>
  );
}
