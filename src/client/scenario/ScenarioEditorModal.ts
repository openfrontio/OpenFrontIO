import { GameMapSize, GameMapType } from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import { html, nothing, svg, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { currentPublicId } from "../Auth";
import { BaseModal } from "../components/BaseModal";
import "../components/map/MapPicker";
import "../components/OfIcon";
import { modalHeader } from "../components/ui/ModalHeader";
import { segmentedControl } from "../components/ui/SegmentedControl";
import { showInGameAlert, showInGameConfirm } from "../InGameModal";
import { timeAgo } from "../Locale";
import { markFeatureSeen } from "../NewFeatures";
import {
  loadCachedManifest,
  terrainMapFileLoader,
} from "../TerrainMapFileLoader";
import { translateText } from "../Utils";
import {
  loadDraftThumbnails,
  removeDraftThumbnail,
  saveDraftWithThumbnail,
} from "./DraftThumbnails";
import { icon } from "./editor/EditorIcons";
import { stockMapStart } from "./EditorEngine";
import {
  heightmapDocument,
  heightmapPixels,
  heightmapSize,
  openHeightmap,
} from "./HeightmapImport";
import {
  isScenarioSize,
  MAX_SIDE,
  MIN_SIDE,
  newScenarioDocument,
  type ScenarioDocument,
  ScenarioDocumentSchema,
} from "./ScenarioDocument";
import { type DraftInfo, scenarioDrafts } from "./ScenarioDrafts";
import { scenarioEditorHash } from "./ScenarioEditorRoute";
import {
  apiErrorText,
  DEFAULT_SIDE,
  handOffNewDraft,
} from "./ScenarioEditorStart";
import {
  ENTRY_CARD_FRAME,
  ENTRY_GRID,
  ENTRY_ROW_FRAME,
  entryRating,
  THUMBNAIL_CARD,
  THUMBNAIL_ROW,
  thumbnail,
} from "./ScenarioEntry";
import { isMapName } from "./ScenarioExport";
import { scenarioThumbnailUrl } from "./ScenarioName";
import {
  createScenario,
  deleteScenario,
  listMyScenarios,
  moveDraftToAccount,
  type MyScenario,
  renameScenarioDraft,
} from "./ScenariosApi";

const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-aquarius";
const BUTTON_BASE = `inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg px-4 py-1 text-sm text-white transition-colors disabled:opacity-50 ${FOCUS}`;
const BUTTON = `${BUTTON_BASE} bg-white/10 font-medium hover:bg-white/15`;
/** The one thing to do next. */
const BUTTON_MAIN = `${BUTTON_BASE} bg-malibu-blue font-semibold hover:bg-aquarius`;
const ICON_BUTTON = `grid size-8 shrink-0 place-items-center rounded-lg text-white/70 transition-colors hover:bg-white/10 hover:text-white disabled:opacity-50 ${FOCUS}`;
const INPUT =
  "h-9 min-w-0 rounded-lg border border-white/10 bg-black/40 px-3 text-sm text-white placeholder-white/50 focus:border-aquarius focus:outline-none";

const RENAME_ICON = icon(
  svg`<path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13 7l4 4" />`,
);
const DELETE_ICON = icon(
  svg`<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />`,
);

/** What a new scenario starts from. */
type Source = "stock" | "blank" | "file";

/** The blank sizes offered, each a stock map's, so it can be pictured. */
const SIZES: {
  label: string;
  width: number;
  height: number;
  like: GameMapType;
}[] = [
  {
    label: "scenario_editor.size_small",
    width: 1000,
    height: 1000,
    like: GameMapType.Pangaea,
  },
  {
    label: "scenario_editor.size_medium",
    width: 2000,
    height: 1500,
    like: GameMapType.Iceland,
  },
  {
    label: "scenario_editor.size_large",
    width: 2904,
    height: 1672,
    like: GameMapType.Europe,
  },
];
/** Tiles per px of the shape drawn for a size. */
const SIZE_SCALE = 28;

const mapName = (type: string): string => {
  const map = maps.find((m) => m.type === type);
  return map === undefined ? "" : translateText(map.translationKey);
};

/** A draft in either list: the account's (by the API) or this browser's. */
interface DraftRef {
  id: string;
  local: boolean;
}

/**
 * The scenario editor's start (docs/ScenarioEditor.md): the account's
 * scenarios and the drafts kept in this browser, and the making of a new one
 * from a stock map, a blank one or a file. Someone with none starts on the
 * new one. Opening or creating a draft moves the URL to it, and Main opens
 * the full-page editor (ScenarioEditor) there.
 */
@customElement("scenario-editor-modal")
export class ScenarioEditorModal extends BaseModal {
  protected routerName?: string = "scenario-editor";

  /** The account's scenarios. */
  @state() private drafts: MyScenario[] = [];
  /** The pictures this browser keeps of the unpublished ones, by id. */
  @state() private pictures = new Map<string, string>();
  /** The scenarios have been listed since the modal opened. */
  @state() private listed = false;
  /** New scenario was pressed. */
  @state() private makingNew = false;
  @state() private source: Source = "stock";
  @state() private mapSearch = "";
  /** The file picked to import, and what it holds. */
  @state() private file: {
    kind: "heightmap" | "scenario";
    file: File;
  } | null = null;
  /** Why the account's scenarios couldn't be listed. */
  @state() private listError = "";
  /** Drafts kept in this browser before they were saved to the API. */
  @state() private localDrafts: DraftInfo[] = [];
  /** The local draft being moved to the account. */
  @state() private moving: string | null = null;
  /** The draft being renamed, and the name typed for it. */
  @state() private renaming: (DraftRef & { name: string }) | null = null;
  /** A draft is being renamed or deleted. */
  @state() private changing = false;
  @state() private name = "";
  @state() private width = DEFAULT_SIDE;
  @state() private height = DEFAULT_SIDE;
  @state() private stockMap = "";
  /** The picked stock map's size, once its manifest is in. */
  @state() private stockSize: { width: number; height: number } | null = null;
  /** A draft is being made: its source read, then created on the API. */
  @state() private creating = false;
  /** Why the last draft couldn't be created. */
  @state() private createError = "";
  /**
   * A draft is opening: the editor loads while the modal is still up, and
   * another create would take its place in the handoff.
   */
  @state() private leaving = false;
  /**
   * Counts closes, so a file read or a create begun before the last one
   * doesn't act on the modal open now.
   */
  private closes = 0;
  /** Counts draft listings, so only the latest one shows. */
  private listing = 0;

  protected onOpen(): void {
    markFeatureSeen("scenario-editor");
    this.leaving = false;
    this.createError = "";
    this.listed = false;
    void this.listDrafts();
  }

  protected onClose(): void {
    this.leaving = false;
    this.renaming = null;
    this.makingNew = false;
    this.file = null;
    this.mapSearch = "";
    // A create still pending can't lock the modal opened next.
    this.creating = false;
    this.closes++;
  }

  /** Whether the new scenario shows, rather than the list. */
  private showsNew(): boolean {
    return this.makingNew || (this.listed && !this.hasList());
  }

  /** Something to list, or why there isn't. */
  private hasList(): boolean {
    return (
      this.drafts.length > 0 ||
      this.localDrafts.length > 0 ||
      this.listError !== ""
    );
  }

  /** Moves the focus on, when what had it has just been replaced. */
  private async focusOn(selector: string): Promise<void> {
    await this.updateComplete;
    this.querySelector<HTMLElement>(selector)?.focus();
  }

  protected renderHeaderSlot(): TemplateResult {
    const isNew = this.showsNew();
    return modalHeader({
      title: translateText(
        isNew ? "scenario_editor.new_scenario" : "scenario_editor.title",
      ),
      onBack: () => {
        // Still listing counts: the list is where New scenario came from.
        if (isNew && (this.hasList() || !this.listed)) {
          this.makingNew = false;
          void this.focusOn("[data-new-scenario]");
        } else this.close();
      },
      ariaLabel: translateText("common.back"),
      rightContent: isNew
        ? undefined
        : html`<button
            type="button"
            class=${BUTTON_MAIN}
            data-new-scenario
            ?disabled=${this.leaving}
            @click=${() => {
              this.makingNew = true;
              void this.focusOn("[data-source] button[aria-pressed=true]");
            }}
          >
            <of-icon name="plus" size="16"></of-icon>
            ${translateText("scenario_editor.new_scenario")}
          </button>`,
    });
  }

  private async listDrafts(): Promise<void> {
    const listing = ++this.listing;
    const before = currentPublicId();
    const [mine, local] = await Promise.all([
      listMyScenarios(),
      scenarioDrafts.list().catch((e: unknown) => {
        console.error("scenario editor: listing local drafts failed:", e);
        return [];
      }),
    ]);
    if (listing !== this.listing) return;
    if (typeof mine === "string") {
      this.drafts = [];
      this.listError = apiErrorText(mine);
    } else {
      this.drafts = mine;
      this.listError = "";
    }
    this.localDrafts = local;
    this.listed = true;
    // Loading them removes those of drafts not listed, so not on a failure.
    if (typeof mine === "string") return;
    // Nor when the account changed, and the list may be the other's.
    const account = currentPublicId();
    if (account === null || (before !== null && before !== account)) return;
    // A published one has the API's picture.
    const pictures = await loadDraftThumbnails(
      account,
      mine.filter((d) => d.latestVersion === null),
    );
    if (listing === this.listing) this.pictures = pictures;
  }

  /** Moves a draft from this browser to the account, then lists both again. */
  private async moveDraft(id: string): Promise<void> {
    if (this.moving !== null) return;
    this.moving = id;
    try {
      const moved = await moveDraftToAccount(id);
      if (typeof moved === "string") void showInGameAlert(apiErrorText(moved));
    } catch (e) {
      console.error("scenario editor: moving the draft failed:", e);
      void showInGameAlert(translateText("scenario_editor.move_failed"));
    } finally {
      this.moving = null;
    }
    await this.listDrafts();
  }

  /**
   * Renames the draft to the name typed, if a map can have it, then lists
   * the drafts again. A name the API refuses leaves the field open to fix.
   */
  private async saveRename(): Promise<void> {
    const renaming = this.renaming;
    if (renaming === null || this.changing) return;
    const name = renaming.name.trim();
    if (!isMapName(name)) return;
    this.changing = true;
    try {
      if (renaming.local) {
        const doc = await scenarioDrafts.load(renaming.id);
        // Removed in another tab since the list loaded.
        if (doc === undefined) {
          void showInGameAlert(apiErrorText("not_found"));
        } else {
          await scenarioDrafts.save(renaming.id, {
            ...doc,
            meta: { ...doc.meta, name },
          });
        }
      } else {
        const draft = this.drafts.find((d) => d.id === renaming.id);
        const renamed =
          draft === undefined
            ? "not_found"
            : await renameScenarioDraft(draft, name, saveDraftWithThumbnail);
        if (typeof renamed === "string") {
          void showInGameAlert(apiErrorText(renamed));
          return;
        }
      }
      this.renaming = null;
    } catch (e) {
      console.error("scenario editor: renaming the draft failed:", e);
      void showInGameAlert(translateText("scenario_editor.rename_failed"));
      return;
    } finally {
      this.changing = false;
    }
    await this.listDrafts();
  }

  /** Deletes the draft once the player confirms, then lists them again. */
  private async deleteDraft(draft: DraftRef, name: string): Promise<void> {
    if (this.changing) return;
    const confirmed = await showInGameConfirm(
      translateText("scenario_editor.delete_draft_confirm", { name }),
      { confirmText: translateText("scenario_editor.delete_draft") },
    );
    if (!confirmed || this.changing) return;
    this.changing = true;
    try {
      if (draft.local) {
        await scenarioDrafts.remove(draft.id);
      } else {
        const deleted = await deleteScenario(draft.id);
        if (deleted !== true) void showInGameAlert(apiErrorText(deleted));
        else void removeDraftThumbnail(draft.id);
      }
    } catch (e) {
      console.error("scenario editor: deleting the draft failed:", e);
      void showInGameAlert(translateText("scenario_editor.delete_failed"));
    } finally {
      this.changing = false;
    }
    await this.listDrafts();
  }

  private openDraft(id: string): void {
    this.leaving = true;
    window.location.hash = scenarioEditorHash(id);
  }

  private async createBlank(): Promise<void> {
    if (!isScenarioSize(this.width, this.height) || !this.draftNameOk()) return;
    const doc = newScenarioDocument(this.draftName(), this.width, this.height);
    await this.create(async () => ({ doc }));
  }

  private async createFromStock(): Promise<void> {
    const map = maps.find((m) => m.type === this.stockMap);
    if (map === undefined || !this.draftNameOk()) return;
    await this.create(async () =>
      stockMapStart(
        this.draftName(),
        await loadMapFiles(terrainMapFileLoader, map.type, GameMapSize.Normal),
      ),
    );
  }

  /**
   * Creates a new draft on the API and opens it. The editor takes its
   * document (handOffNewDraft) and saves it as edits do, so a save that
   * fails can be retried.
   */
  private async create(
    begin: () => Promise<{ doc: ScenarioDocument; files?: MapFiles }>,
  ): Promise<void> {
    if (this.creating || this.leaving) return;
    this.creating = true;
    this.createError = "";
    const closes = this.closes;
    // The modal closed (and maybe opened again) since this began.
    const stale = () => this.closes !== closes;
    try {
      const { doc, files } = await begin();
      const created = await createScenario(doc.meta);
      if (typeof created === "string") {
        if (!stale()) this.createError = apiErrorText(created);
        return;
      }
      // Kept even if the modal closed meanwhile: the draft is in the list
      // next time, and opens with this document.
      handOffNewDraft({ id: created.id, doc, files });
      if (this.isModalOpen && !stale()) this.openDraft(created.id);
    } catch (e) {
      console.error("scenario editor: creating the draft failed:", e);
      if (!stale()) {
        this.createError = translateText("scenario_editor.create_failed");
      }
    } finally {
      if (!stale()) this.creating = false;
    }
  }

  private draftName(): string {
    const untitled = translateText("scenario_editor.untitled");
    // A translated fallback may not be a name a map can have.
    return (
      this.name.trim() || (isMapName(untitled) ? untitled : "Untitled scenario")
    );
  }

  /**
   * Whether the name typed for a new draft is one it can publish under as a
   * map (blank takes the fallback). The editor renames it only to such a
   * name too.
   */
  private draftNameOk(): boolean {
    return this.name.trim() === "" || isMapName(this.name.trim());
  }

  private async pickStockMap(type: string): Promise<void> {
    this.stockMap = type;
    this.stockSize = null;
    const map = maps.find((m) => m.type === type);
    if (map === undefined) return;
    try {
      const { width, height } = (await loadCachedManifest(map.type)).map;
      if (this.stockMap === type) this.stockSize = { width, height };
    } catch (e) {
      console.error("scenario editor: loading the map's manifest failed:", e);
    }
  }

  /**
   * Creates a draft whose terrain is a PNG, at the image's size cropped as
   * the generator crops it.
   */
  private async createFromHeightmap(file: File): Promise<void> {
    if (this.creating || !this.draftNameOk()) return;
    // The name checked: the field stays editable while the file is read.
    const name = this.draftName();
    const closes = this.closes;
    let doc: ScenarioDocument;
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await openHeightmap(file);
      const size = heightmapSize(bitmap.width, bitmap.height);
      if (size === null) {
        void showInGameAlert(
          translateText("scenario_editor.import_heightmap_too_small", {
            width: bitmap.width,
            height: bitmap.height,
            min: MIN_SIDE,
          }),
        );
        return;
      }
      const { width, height } = size;
      doc = heightmapDocument(
        name,
        width,
        height,
        heightmapPixels(bitmap, width, height),
      );
    } catch (e) {
      // Not an image, or a canvas over the browser's size limit.
      console.error("scenario editor: reading the heightmap failed:", e);
      void showInGameAlert(
        translateText("scenario_editor.import_heightmap_failed"),
      );
      return;
    } finally {
      bitmap?.close();
    }
    // Closed (or closed and opened again), or another draft started,
    // meanwhile.
    if (!this.isModalOpen || this.closes !== closes || this.creating) return;
    await this.create(async () => ({ doc }));
  }

  /**
   * Creates a draft from a scenario file: a document in its stored form, as
   * the API keeps it. The draft takes the name typed, or with none the
   * file's (unless no map could have it), and the file's description.
   */
  private async createFromFile(file: File): Promise<void> {
    if (this.creating || !this.draftNameOk()) return;
    // The name checked: the field stays editable while the file is read.
    const typed = this.name.trim() !== "";
    const name = this.draftName();
    const closes = this.closes;
    let doc: ScenarioDocument;
    try {
      doc = ScenarioDocumentSchema.parse(JSON.parse(await file.text()));
    } catch (e) {
      console.error("scenario editor: reading the scenario file failed:", e);
      void showInGameAlert(translateText("scenario_editor.import_file_failed"));
      return;
    }
    // Closed (or closed and opened again), or another draft started,
    // meanwhile.
    if (!this.isModalOpen || this.closes !== closes || this.creating) return;
    if (typed || !isMapName(doc.meta.name)) {
      doc = { ...doc, meta: { ...doc.meta, name } };
    }
    await this.create(async () => ({ doc }));
  }

  /** Creates the draft from what's picked. */
  private createPicked(): void {
    if (this.source === "stock") void this.createFromStock();
    else if (this.source === "blank") void this.createBlank();
    else if (this.file?.kind === "heightmap") {
      void this.createFromHeightmap(this.file.file);
    } else if (this.file?.kind === "scenario") {
      void this.createFromFile(this.file.file);
    }
  }

  protected renderBody(): TemplateResult {
    return this.showsNew() ? this.renderNew() : this.renderList();
  }

  // ---- The list ----

  private renderList(): TemplateResult {
    const drafts = this.drafts.filter((d) => d.latestVersion === null);
    const published = this.drafts.filter((d) => d.latestVersion !== null);
    const section = (
      name: string,
      title: string,
      count: number,
      content: () => TemplateResult,
    ) =>
      count === 0
        ? nothing
        : html`<section class="flex flex-col gap-3" data-section=${name}>
            <h2 class="flex items-baseline gap-2 text-base font-semibold">
              ${translateText(title)}
              <span class="text-sm font-normal text-white/60">${count}</span>
            </h2>
            ${content()}
          </section>`;
    return html`<div class="flex flex-col gap-6 p-4 text-sm text-white lg:p-6">
      ${
        this.listError !== ""
          ? html`<p class="text-red-400" data-list-error>${this.listError}</p>`
          : nothing
      }
      ${
        this.listed
          ? nothing
          : html`<p class="text-white/60">
              ${translateText("scenario_editor.loading")}
            </p>`
      }
      ${section(
        "drafts",
        "scenario_editor.drafts",
        drafts.length,
        () =>
          html`<ul class=${ENTRY_GRID}>
            ${drafts.map((d) => this.renderDraft(d))}
          </ul>`,
      )}
      ${section(
        "published",
        "scenario_editor.published_scenarios",
        published.length,
        () =>
          html`<ul class=${ENTRY_GRID}>
            ${published.map((d) => this.renderDraft(d))}
          </ul>`,
      )}
      ${section(
        "local",
        "scenario_editor.local_drafts",
        this.localDrafts.length,
        () =>
          html`<p class="text-white/60">
              ${translateText("scenario_editor.local_drafts_hint")}
            </p>
            <ul class="flex flex-col gap-2">
              ${this.localDrafts.map((d) => this.renderLocalDraft(d))}
            </ul>`,
      )}
    </div>`;
  }

  /**
   * One of the account's scenarios, which a click opens. A published one
   * keeps its name and can't be deleted, and opens on its next version.
   */
  private renderDraft(d: MyScenario) {
    const ref = { id: d.id, local: false };
    const version = d.latestVersion;
    const picture =
      version === null
        ? (this.pictures.get(d.id) ?? null)
        : scenarioThumbnailUrl(d.id, version);
    if (this.isRenaming(ref)) {
      return html`<li class=${ENTRY_CARD_FRAME} data-draft=${d.id}>
        ${thumbnail(picture, THUMBNAIL_CARD)}
        <div class="flex flex-col gap-2 px-1 pb-1">
          ${this.renderRenameField()}
        </div>
      </li>`;
    }
    const facts =
      version === null
        ? [
            d.documentUpdatedAt
              ? translateText("scenario_editor.edited", {
                  when: timeAgo(new Date(d.documentUpdatedAt)),
                })
              : null,
          ]
        : [
            translateText("scenario_editor.version", { version }),
            entryRating(d),
          ];
    return html`<li
      class="${ENTRY_CARD_FRAME} transition-colors hover:bg-white/10"
      data-draft=${d.id}
    >
      <!-- The button covers the card, and the icons sit over it. -->
      <button
        type="button"
        class="flex min-w-0 flex-col gap-2 text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-aquarius disabled:opacity-50"
        ?disabled=${this.creating || this.leaving || this.changing}
        @click=${() => this.openDraft(d.id)}
      >
        ${thumbnail(picture, THUMBNAIL_CARD)}
        <span
          class="block w-full min-w-0 px-1 pb-1 ${version === null ? "pe-18" : ""}"
        >
          <span class="block truncate font-semibold">${d.name}</span>
          <span class="block truncate text-[13px] leading-5 text-white/60"
            >${facts.filter((f) => f !== null).join(" · ")}</span
          >
        </span>
      </button>
      ${
        version === null
          ? html`<span class="absolute end-2 bottom-3 z-10 flex">
              ${this.renderDraftActions(ref, d.name)}
            </span>`
          : nothing
      }
    </li>`;
  }

  private renderLocalDraft(d: DraftInfo) {
    const ref = { id: d.id, local: true };
    if (this.isRenaming(ref)) {
      return html`<li class=${ENTRY_ROW_FRAME} data-local-draft=${d.id}>
        <div class="flex min-w-0 flex-1 flex-col gap-2 p-1">
          ${this.renderRenameField()}
        </div>
      </li>`;
    }
    return html`<li
      class="${ENTRY_ROW_FRAME} flex-wrap"
      data-local-draft=${d.id}
    >
      ${thumbnail(null, THUMBNAIL_ROW)}
      <div class="min-w-32 flex-1">
        <div class="truncate font-semibold">${d.name}</div>
        ${
          typeof d.savedAt === "number"
            ? html`<div class="truncate text-[13px] leading-5 text-white/60">
                ${translateText("scenario_editor.edited", {
                  when: timeAgo(new Date(d.savedAt)),
                })}
              </div>`
            : nothing
        }
      </div>
      <button
        type="button"
        class=${BUTTON}
        ?disabled=${this.moving !== null || this.changing}
        @click=${() => void this.moveDraft(d.id)}
      >
        ${translateText(
          this.moving === d.id
            ? "scenario_editor.moving"
            : "scenario_editor.move_to_account",
        )}
      </button>
      <span class="flex">${this.renderDraftActions(ref, d.name)}</span>
    </li>`;
  }

  private isRenaming(draft: DraftRef): boolean {
    return (
      this.renaming?.id === draft.id && this.renaming.local === draft.local
    );
  }

  /** Rename and Delete. */
  private renderDraftActions(draft: DraftRef, name: string) {
    const busy =
      this.changing || this.creating || this.leaving || this.moving !== null;
    const rename = translateText("scenario_editor.rename_draft");
    const remove = translateText("scenario_editor.delete_draft");
    return html`<button
        type="button"
        class=${ICON_BUTTON}
        title=${rename}
        aria-label="${rename}: ${name}"
        ?disabled=${busy}
        data-rename-draft
        @click=${() => {
          this.renaming = { ...draft, name };
          void this.focusOn("[data-rename-draft-input]");
        }}
      >
        ${RENAME_ICON}
      </button>
      <button
        type="button"
        class=${ICON_BUTTON}
        title=${remove}
        aria-label="${remove}: ${name}"
        ?disabled=${busy}
        data-delete-draft
        @click=${() => void this.deleteDraft(draft, name)}
      >
        ${DELETE_ICON}
      </button>`;
  }

  /** The new name for the draft being renamed: Enter saves, Escape cancels. */
  private renderRenameField() {
    const typed = this.renaming?.name ?? "";
    const ok = isMapName(typed.trim());
    return html`<input
        class=${INPUT}
        maxlength="29"
        aria-label=${translateText("scenario_editor.name")}
        aria-invalid=${!ok}
        data-rename-draft-input
        .value=${typed}
        @input=${(e: Event) => {
          if (this.renaming !== null) {
            this.renaming = {
              ...this.renaming,
              name: (e.target as HTMLInputElement).value,
            };
          }
        }}
        @keydown=${(e: KeyboardEvent) => {
          if (e.key === "Enter") void this.saveRename();
          else if (e.key === "Escape") {
            // The modal closes on Escape too; this only ends the rename,
            // and not while it saves (as Cancel): the draft's Open would
            // be back, and the editor could open it under the old name.
            e.stopPropagation();
            if (!this.changing) this.renaming = null;
          }
        }}
      />
      ${ok ? nothing : nameInvalid()}
      <span class="flex gap-2">
        <button
          type="button"
          class=${BUTTON_MAIN}
          ?disabled=${!ok || this.changing}
          data-save-rename
          @click=${() => void this.saveRename()}
        >
          ${translateText("scenario_editor.save_name")}
        </button>
        <button
          type="button"
          class=${BUTTON}
          ?disabled=${this.changing}
          @click=${() => (this.renaming = null)}
        >
          ${translateText("common.cancel")}
        </button>
      </span>`;
  }

  // ---- The new scenario ----

  private renderNew(): TemplateResult {
    return html`<div class="flex min-h-full flex-col text-sm text-white">
      <div class="flex flex-1 flex-col gap-4 p-4 lg:p-6">
        <div data-source>
          ${segmentedControl<Source>({
            ariaLabel: translateText("scenario_editor.start_from"),
            value: this.source,
            onChange: (source) => {
              this.source = source;
              this.createError = "";
            },
            options: [
              {
                value: "stock",
                label: translateText("scenario_editor.from_map"),
              },
              {
                value: "blank",
                label: translateText("scenario_editor.from_blank"),
              },
              {
                value: "file",
                label: translateText("scenario_editor.from_file"),
              },
            ],
          })}
        </div>
        ${
          this.source === "stock"
            ? this.renderStock()
            : this.source === "blank"
              ? this.renderBlank()
              : this.renderFiles()
        }
      </div>
      ${this.renderCreateBar()}
    </div>`;
  }

  /** What the new scenario starts from, and whether that can be created. */
  private picked(): { text: string; ok: boolean; problem?: boolean } {
    switch (this.source) {
      case "stock": {
        if (this.stockMap === "") {
          return {
            text: translateText("scenario_editor.choose_map"),
            ok: false,
          };
        }
        const size = this.stockSize;
        const name = mapName(this.stockMap);
        if (size === null) return { text: name, ok: false };
        return isScenarioSize(size.width, size.height)
          ? { text: `${name}, ${size.width} × ${size.height}`, ok: true }
          : { text: stockTooLarge(size), ok: false, problem: true };
      }
      case "blank":
        return isScenarioSize(this.width, this.height)
          ? { text: `${this.width} × ${this.height}`, ok: true }
          : {
              text: translateText("scenario_editor.size_rule", {
                max: MAX_SIDE.toLocaleString(),
              }),
              ok: false,
              problem: true,
            };
      case "file":
        return this.file === null
          ? { text: translateText("scenario_editor.choose_file"), ok: false }
          : { text: this.file.file.name, ok: true };
    }
  }

  /** The name, what's picked and Create, kept in view at the bottom. */
  private renderCreateBar(): TemplateResult {
    const nameOk = this.draftNameOk();
    const picked = this.picked();
    const busy = this.creating || this.leaving;
    return html`<div
      class="sticky bottom-0 z-10 flex flex-col gap-2 border-t border-white/10 bg-[#101218] px-4 py-3 lg:px-6"
    >
      ${
        this.createError !== ""
          ? html`<p class="text-red-400" data-create-error>
              ${this.createError}
            </p>`
          : nothing
      }
      ${nameOk ? nothing : nameInvalid()}
      ${
        picked.problem
          ? html`<p class="text-red-400" data-picked>${picked.text}</p>`
          : nothing
      }
      <div class="flex flex-wrap items-center gap-3">
        <label class="flex min-w-48 flex-1 items-center gap-3">
          <span class="text-white/60"
            >${translateText("scenario_editor.name")}</span
          >
          <input
            class="${INPUT} flex-1"
            maxlength="29"
            placeholder=${translateText("scenario_editor.untitled")}
            aria-invalid=${!nameOk}
            .value=${this.name}
            @input=${(e: Event) =>
              (this.name = (e.target as HTMLInputElement).value)}
          />
        </label>
        ${
          picked.problem
            ? nothing
            : html`<span
                class="max-w-72 min-w-0 truncate text-white/60"
                title=${picked.text}
                data-picked
                >${picked.text}</span
              >`
        }
        <button
          type="button"
          class="${BUTTON_MAIN} max-sm:w-full"
          ?disabled=${!nameOk || !picked.ok || busy}
          data-create
          @click=${() => this.createPicked()}
        >
          ${translateText(
            busy ? "scenario_editor.loading" : "scenario_editor.create",
          )}
        </button>
      </div>
    </div>`;
  }

  private renderStock(): TemplateResult {
    const search = translateText("map_component.search_maps");
    return html`<input
        type="search"
        class=${INPUT}
        placeholder=${search}
        aria-label=${search}
        .value=${this.mapSearch}
        @input=${(e: Event) =>
          (this.mapSearch = (e.target as HTMLInputElement).value)}
      />
      <map-picker
        .selectedMap=${this.stockMap as GameMapType}
        .searchQuery=${this.mapSearch}
        .hideRandom=${true}
        .unavailable=${stockUnavailable}
        .onSelectMap=${(map: GameMapType) => void this.pickStockMap(map)}
      ></map-picker>`;
  }

  private renderBlank(): TemplateResult {
    const side = (label: string, value: number, set: (value: number) => void) =>
      html`<label class="flex items-center gap-2">
        <span class="text-white/60">${translateText(label)}</span>
        <input
          type="number"
          step="4"
          min=${MIN_SIDE}
          max=${MAX_SIDE}
          class="${INPUT} w-24"
          .value=${String(value)}
          @input=${(e: Event) => set(Number((e.target as HTMLInputElement).value))}
        />
      </label>`;
    return html`<div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
        ${SIZES.map(
          (s) =>
            html`<button
              type="button"
              class="flex flex-col rounded-xl border border-white/10 bg-white/5 p-3 text-left transition-colors hover:bg-white/10 aria-pressed:border-aquarius aria-pressed:bg-malibu-blue/20 ${FOCUS}"
              aria-pressed=${this.width === s.width && this.height === s.height}
              data-size="${s.width}x${s.height}"
              @click=${() => {
                this.width = s.width;
                this.height = s.height;
              }}
            >
              <span class="grid h-24 place-items-center self-stretch">
                <span
                  class="block rounded-xs border border-white/60 bg-white/10"
                  style="width: ${s.width / SIZE_SCALE}px; height: ${s.height / SIZE_SCALE}px"
                ></span>
              </span>
              <span class="font-semibold">${translateText(s.label)}</span>
              <span class="text-[13px] leading-5 text-white/60"
                >${s.width} × ${s.height}</span
              >
              <span class="text-[13px] leading-5 text-white/60"
                >${translateText("scenario_editor.same_size_as", {
                  map: mapName(s.like),
                })}</span
              >
            </button>`,
        )}
      </div>
      <div class="flex flex-col gap-3">
        <h2 class="font-semibold">
          ${translateText("scenario_editor.own_size")}
        </h2>
        <div class="flex flex-wrap items-center gap-4">
          ${side("scenario_editor.width", this.width, (v) => (this.width = v))}
          ${side(
            "scenario_editor.height",
            this.height,
            (v) => (this.height = v),
          )}
        </div>
      </div>`;
  }

  private renderFiles(): TemplateResult {
    const option = (
      kind: "heightmap" | "scenario",
      accept: string,
      title: string,
      hint: string,
    ) =>
      html`<label
        class="relative flex cursor-pointer items-center gap-4 rounded-xl border p-4 transition-colors hover:bg-white/10 has-focus-visible:outline-2 has-focus-visible:outline-aquarius ${
          this.file?.kind === kind
            ? "border-aquarius bg-malibu-blue/20"
            : "border-white/10 bg-white/5"
        }"
      >
        <span class="min-w-0 flex-1">
          <span class="block font-semibold">${translateText(title)}</span>
          <span class="block text-[13px] leading-5 text-white/60">${hint}</span>
        </span>
        <span class=${BUTTON} aria-hidden="true"
          >${translateText("scenario_editor.browse_files")}</span
        >
        <input
          type="file"
          accept=${accept}
          class="sr-only"
          @change=${(e: Event) => {
            const input = e.target as HTMLInputElement;
            const file = input.files?.[0];
            // So picking the same file again counts as a change.
            input.value = "";
            if (file !== undefined) this.file = { kind, file };
          }}
        />
      </label>`;
    return html`${option(
      "heightmap",
      "image/png",
      "scenario_editor.file_heightmap",
      translateText("scenario_editor.heightmap_hint", {
        min: MIN_SIDE,
        max: MAX_SIDE.toLocaleString(),
      }),
    )}
    ${option(
      "scenario",
      ".json,application/json",
      "scenario_editor.file_scenario",
      translateText("scenario_editor.file_scenario_hint"),
    )}`;
  }
}

const nameInvalid = () =>
  html`<span class="text-sm text-red-400" data-name-invalid>
    ${translateText("scenario_editor.name_invalid")}
  </span>`;

const stockTooLarge = (size: { width: number; height: number }): string =>
  translateText("scenario_editor.stock_too_large", {
    width: size.width,
    height: size.height,
    max: MAX_SIDE.toLocaleString(),
  });

/** Why the editor can't take a stock map, for the map picker. */
const stockUnavailable = (size: {
  width: number;
  height: number;
}): string | null =>
  isScenarioSize(size.width, size.height) ? null : stockTooLarge(size);
