"use client";

import { useState } from "react";
import Link from "next/link";
import {
  useProjectQuery,
  useProjectMutation,
} from "@/components/project/use-project-convex";
import { useProjectPath } from "@/components/project/ProjectProvider";
import { api } from "@/convex/_generated/api";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AdminPageHeader } from "@/components/layout/AdminPageHeader";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  PlusIcon,
  MoreHorizontalIcon,
  ClapperboardIcon,
  Loader2Icon,
} from "lucide-react";
import { ComboCooldownSettingsButton } from "@/components/scripts/ComboCooldownSettingsButton";
import type { FunctionReturnType } from "convex/server";
import { useTranslations } from "next-intl";
import { useConvexError } from "@/lib/use-convex-error";

type Campaign = FunctionReturnType<typeof api.scripts.listCampaigns>[number];

/**
 * SCRIPTS — les campagnes du projet, en cartes.
 *
 * Deux cartes de la maquette : les campagnes actives, puis les archivées (le
 * serveur les trie déjà ainsi). Chaque campagne est un sous-bloc arrondi
 * cliquable en entier — le nom est le lien, étiré sur la carte — avec son
 * statut et son menu d'actions (modifier, archiver/réactiver, supprimer).
 */
export default function ScriptsPage() {
  const tr = useTranslations("admin.scripts.ScriptsPage");
  const campaigns = useProjectQuery(api.scripts.listCampaigns, {});
  const [editTarget, setEditTarget] = useState<Campaign | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const actives = (campaigns ?? []).filter((c) => c.status !== "archived");
  const archived = (campaigns ?? []).filter((c) => c.status === "archived");

  return (
    <div className="main">
      <AdminPageHeader
        title={tr("scripts")}
        subtitle={tr("campagnesCombinatoiresHookFluxCta")}
        actions={
          <>
            <ComboCooldownSettingsButton />
            <button
              type="button"
              className="jv-scripts-hb go"
              onClick={() => setCreateOpen(true)}
            >
              <PlusIcon />
              {tr("nouvelleCampagne")}
            </button>
          </>
        }
      />

      {campaigns === undefined ? (
        <section className="card">
          <Skeleton className="h-6 w-40 rounded-full" />
          <div className="jv-scripts-grid">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-[120px] rounded-[20px]" />
            ))}
          </div>
        </section>
      ) : campaigns.length === 0 ? (
        <section className="card">
          <div className="jv-scripts-empty">
            <ClapperboardIcon />
            <p>{tr("aucuneCampagneCreeTaPremiere")}</p>
          </div>
        </section>
      ) : (
        <>
          {actives.length > 0 && (
            <CampaignGroup
              title={tr("sectionActives")}
              campaigns={actives}
              onEdit={setEditTarget}
            />
          )}
          {archived.length > 0 && (
            <CampaignGroup
              title={tr("sectionArchivees")}
              campaigns={archived}
              onEdit={setEditTarget}
            />
          )}
        </>
      )}

      <CampaignDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        campaign={null}
      />
      <CampaignDialog
        open={editTarget !== null}
        onOpenChange={(o) => !o && setEditTarget(null)}
        campaign={editTarget}
      />
    </div>
  );
}

function CampaignGroup({
  title,
  campaigns,
  onEdit,
}: {
  title: string;
  campaigns: Campaign[];
  onEdit: (c: Campaign) => void;
}) {
  return (
    <section className="card">
      <div className="ch">
        <h2 className="cti">
          {title}
          <span className="gp">{campaigns.length}</span>
        </h2>
      </div>
      <div className="jv-scripts-grid">
        {campaigns.map((c) => (
          <CampaignCard key={c._id} campaign={c} onEdit={() => onEdit(c)} />
        ))}
      </div>
    </section>
  );
}

function CampaignCard({
  campaign,
  onEdit,
}: {
  campaign: Campaign;
  onEdit: () => void;
}) {
  const tr = useTranslations("admin.scripts.ScriptsPage");
  const projectPath = useProjectPath();
  const archived = campaign.status === "archived";
  return (
    <article className={cn("jv-scripts-camp", archived && "off")}>
      {/* Le nom est LE lien de la carte : son ::after la couvre en entier. */}
      <Link
        href={projectPath(`/scripts/${campaign._id}`)}
        prefetch={false}
        className="jv-scripts-cn"
      >
        {campaign.name}
      </Link>
      <div className="jv-scripts-cf">
        {archived ? (
          <span className="st n">{tr("archivee")}</span>
        ) : (
          <span className="st ok">
            <i />
            {tr("active")}
          </span>
        )}
        <CampaignActions campaign={campaign} onEdit={onEdit} />
      </div>
    </article>
  );
}

function CampaignActions({
  campaign,
  onEdit,
}: {
  campaign: Campaign;
  onEdit: () => void;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.CampaignActions");
  const tPage = useTranslations("admin.scripts.ScriptsPage");
  const update = useProjectMutation(api.scripts.updateCampaign);
  const remove = useProjectMutation(api.scripts.deleteCampaign);
  const isArchived = campaign.status === "archived";

  async function toggleArchive() {
    try {
      await update({
        id: campaign._id,
        status: isArchived ? "active" : "archived",
      });
      toast.success(isArchived ? tr("reactivee") : tr("archivee"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  async function onDelete() {
    try {
      await remove({ id: campaign._id });
      toast.success(tr("campagneSupprimee"));
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            className="ib sm jv-scripts-i"
            aria-label={tPage("actionsCampagne")}
          >
            <MoreHorizontalIcon />
          </button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>{tr("modifier")}</DropdownMenuItem>
        <DropdownMenuItem onClick={toggleArchive}>
          {isArchived ? tr("reactiver") : tr("archiver")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive" onClick={onDelete}>
          {tr("supprimer")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CampaignDialog({
  open,
  onOpenChange,
  campaign,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  campaign: Campaign | null;
}) {
  const showError = useConvexError();
  const tr = useTranslations("admin.scripts.CampaignDialog");
  const create = useProjectMutation(api.scripts.createCampaign);
  const update = useProjectMutation(api.scripts.updateCampaign);
  const isEdit = campaign !== null;
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  // Réinitialise les champs à l'ouverture (key force le remount via `open`).
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setName(campaign?.name ?? "");
    }
  }

  async function onSubmit() {
    if (name.trim().length === 0) {
      toast.error(tr("leNomEstRequis"));
      return;
    }
    setBusy(true);
    try {
      if (isEdit) {
        await update({ id: campaign._id, name });
        toast.success(tr("campagneMiseAJour"));
      } else {
        await create({ name });
        toast.success(tr("campagneCreee"));
      }
      onOpenChange(false);
    } catch (e) {
      toast.error(showError(e, tr("uneErreurEstSurvenue")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="jv jv-scripts-dlg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? tr("modifierLaCampagne") : tr("nouvelleCampagne")}
          </DialogTitle>
          <DialogDescription>
            {tr("uneCampagneRegroupeLesHooks")}
          </DialogDescription>
        </DialogHeader>
        <div className="jv-scripts-f">
          <Label htmlFor="campaign-name">{tr("nom")}</Label>
          <Input
            id="campaign-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr("exAngleGainDeTemps")}
          />
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {tr("annuler")}
          </Button>
          <Button onClick={onSubmit} disabled={busy}>
            {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}
            {isEdit ? tr("enregistrer") : tr("creer")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
