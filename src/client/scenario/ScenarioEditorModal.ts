import { GameMapSize } from "@openfront/engine-api/game/GameTypes";
import type { MapFiles } from "@openfront/engine-api/game/MapFiles";
import { maps } from "@openfront/engine-api/game/Maps.gen";
import { loadMapFiles } from "@openfront/shared/GameMapLoader";
import { html, nothing, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { BaseModal } from "../components/BaseModal";
import { modalHeader } from "../components/ui/ModalHeader";
import { showInGameAlert, showInGameConfirm } from "../InGameModal";
import { markFeatureSeen } from "../NewFeatures";
import {
  loadCachedManifest,
  terrainMapFileLoader,
} from "../TerrainMapFileLoader";
import { translateText } from "../Utils";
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
import { isMapName } from "./ScenarioExport";
import {
  createScenario,
  deleteScenario,
  listMyScenarios,
  moveDraftToAccount,
  type MyScenario,
  renameScenarioDraft,
} from "./ScenariosApi";

const BUTTON =
  "px-3 py-1.5 rounded-lg text-sm font-bold bg-blue-600 hover:bg-blue-500 text-white disabled:opacity-50";
const SMALL_BUTTON =
  "shrink-0 px-2 py-1 rounded-lg text-sm bg-white/10 hover:bg-white/20 text-white disabled:opacity-50";

/** A draft in either list: the account's (by the API) or this browser's. */
interface DraftRef {
  id: string;
  local: boolean;
}
const INPUT =
  "rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-sm text-white";

/** A collapsible section's title row; its arrow turns when the section opens. */
const summary = (title: string) =>
  html`<summary
    class="flex cursor-pointer list-none items-center gap-2 font-semibold [&::-webkit-details-marker]:hidden"
  >
    <span class="transition-transform group-open:rotate-90">▸</span>
    ${title}
  </summary>`;

/**
 * The scenario editor's start (docs/ScenarioEditor.md): a new scenario's
 * name, size and source, then the account's drafts and the ones kept in
 * this browser. Opening or creating a draft moves the URL to it, and Main
 * opens the full-page editor (ScenarioEditor) there.
 */
@customElement("scenario-editor-modal")
export class ScenarioEditorModal extends BaseModal {
  protected routerName?: string = "scenario-editor";

  /** The account's scenarios. */
  @state() private drafts: MyScenario[] = [];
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
    void this.listDrafts();
  }

  protected onClose(): void {
    this.leaving = false;
    this.renaming = null;
    // A create still pending can't lock the modal opened next.
    this.creating = false;
    this.closes++;
  }

  protected renderHeaderSlot(): TemplateResult {
    return modalHeader({
      title: translateText("scenario_editor.title"),
      onBack: () => this.close(),
      ariaLabel: translateText("common.back"),
    });
  }

  private async listDrafts(): Promise<void> {
    const listing = ++this.listing;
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
            : await renameScenarioDraft(draft, name);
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
  private async createFromHeightmap(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    // Picking the same file again imports it again.
    input.value = "";
    if (file === undefined || this.creating || !this.draftNameOk()) return;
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
   * the API keeps it. The draft takes the file's name (unless no map could
   * have it) and description.
   */
  private async createFromFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    // Picking the same file again imports it again.
    input.value = "";
    if (file === undefined || this.creating || !this.draftNameOk()) return;
    // The name checked: the field stays editable while the file is read.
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
    // A name no map can have (an older file's) gives way to the typed one.
    if (!isMapName(doc.meta.name)) {
      doc = { ...doc, meta: { ...doc.meta, name } };
    }
    await this.create(async () => ({ doc }));
  }

  protected renderBody(): TemplateResult {
    return html`<div class="flex flex-col gap-4 p-4 lg:p-6 text-white">
      ${
        this.listError !== ""
          ? html`<p class="text-sm text-red-400">${this.listError}</p>`
          : nothing
      }
      ${this.renderNew()} ${this.renderDrafts()} ${this.renderLocalDrafts()}
    </div>`;
  }

  /**
   * The account's scenarios, in two lists: drafts nothing's been published
   * from yet, which can be renamed and deleted, and published ones, opened
   * to work on their next version.
   */
  private renderDrafts() {
    const drafts = this.drafts.filter((d) => d.latestVersion === null);
    const published = this.drafts.filter((d) => d.latestVersion !== null);
    return html`${
      drafts.length === 0
        ? nothing
        : html`<details class="group" data-drafts>
            ${summary(translateText("scenario_editor.drafts"))}
            <ul class="mt-2 flex flex-col gap-1">
              ${drafts.map((d) => this.renderDraft(d))}
            </ul>
          </details>`
    }
    ${
      published.length === 0
        ? nothing
        : html`<details class="group" data-published>
            ${summary(translateText("scenario_editor.published_scenarios"))}
            <ul class="mt-2 flex flex-col gap-1">
              ${published.map((d) => this.renderDraft(d))}
            </ul>
          </details>`
    }`;
  }

  private renderDraft(d: MyScenario) {
    const ref = { id: d.id, local: false };
    return html`
      <li class="flex items-center gap-2" data-draft=${d.id}>
        ${
          this.isRenaming(ref)
            ? this.renderRenameField()
            : html`<button
                class="min-w-0 flex-1 rounded-lg bg-white/5 border border-white/10 px-3 py-2 text-left hover:bg-white/10 disabled:opacity-50"
                ?disabled=${this.creating || this.leaving || this.changing}
                @click=${() => this.openDraft(d.id)}
              >
                ${d.name}
                ${
                  d.latestVersion === null
                    ? nothing
                    : html`<span class="text-sm text-white/50">
                        ${translateText("scenario_editor.version", {
                          version: d.latestVersion,
                        })}
                      </span>`
                }
              </button>`
        }
        ${
          // A published scenario keeps its name and can't be deleted.
          d.latestVersion === null
            ? this.renderDraftActions(ref, d.name)
            : nothing
        }
      </li>
    `;
  }

  private isRenaming(draft: DraftRef): boolean {
    return (
      this.renaming?.id === draft.id && this.renaming.local === draft.local
    );
  }

  /** Rename and Delete, for a draft not being renamed. */
  private renderDraftActions(draft: DraftRef, name: string) {
    if (this.isRenaming(draft)) return nothing;
    const busy =
      this.changing || this.creating || this.leaving || this.moving !== null;
    return html`<button
        class=${SMALL_BUTTON}
        ?disabled=${busy}
        data-rename-draft
        @click=${() => (this.renaming = { ...draft, name })}
      >
        ${translateText("scenario_editor.rename_draft")}
      </button>
      <button
        class=${SMALL_BUTTON}
        ?disabled=${busy}
        data-delete-draft
        @click=${() => void this.deleteDraft(draft, name)}
      >
        ${translateText("scenario_editor.delete_draft")}
      </button>`;
  }

  /** The new name for the draft being renamed: Enter saves, Escape cancels. */
  private renderRenameField() {
    const typed = this.renaming?.name ?? "";
    const ok = isMapName(typed.trim());
    return html`<span class="flex min-w-0 flex-1 flex-col gap-1">
        <input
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
        ${
          ok
            ? nothing
            : html`<span class="text-sm text-red-400" data-name-invalid>
                ${translateText("scenario_editor.name_invalid")}
              </span>`
        }
      </span>
      <button
        class=${SMALL_BUTTON}
        ?disabled=${!ok || this.changing}
        data-save-rename
        @click=${() => void this.saveRename()}
      >
        ${translateText("scenario_editor.save_name")}
      </button>
      <button
        class=${SMALL_BUTTON}
        ?disabled=${this.changing}
        @click=${() => (this.renaming = null)}
      >
        ${translateText("common.cancel")}
      </button>`;
  }

  private renderLocalDrafts() {
    if (this.localDrafts.length === 0) return nothing;
    return html`<section class="flex flex-col gap-2">
      <h2 class="font-semibold">
        ${translateText("scenario_editor.local_drafts")}
      </h2>
      <p class="text-sm text-white/50">
        ${translateText("scenario_editor.local_drafts_hint")}
      </p>
      <ul class="flex flex-col gap-1">
        ${this.localDrafts.map((d) => {
          const ref = { id: d.id, local: true };
          return html`
            <li
              class="flex items-center gap-2 rounded-lg bg-white/5 border border-white/10 px-3 py-2"
              data-local-draft=${d.id}
            >
              ${
                this.isRenaming(ref)
                  ? this.renderRenameField()
                  : html`<span class="min-w-0 flex-1 truncate">${d.name}</span>
                      <button
                        class=${BUTTON}
                        ?disabled=${this.moving !== null || this.changing}
                        @click=${() => void this.moveDraft(d.id)}
                      >
                        ${translateText(
                          this.moving === d.id
                            ? "scenario_editor.moving"
                            : "scenario_editor.move_to_account",
                        )}
                      </button>`
              }
              ${this.renderDraftActions(ref, d.name)}
            </li>
          `;
        })}
      </ul>
    </section>`;
  }

  private renderNew() {
    const stock = this.stockSize;
    const stockFits =
      stock !== null && isScenarioSize(stock.width, stock.height);
    const nameOk = this.draftNameOk();
    const sizeOk = isScenarioSize(this.width, this.height);
    const canCreate = nameOk && !this.creating && !this.leaving;
    const fileButton = `${BUTTON} ${canCreate ? "cursor-pointer" : "pointer-events-none opacity-50"}`;
    const stockMaps = maps
      .filter((m) => m.hidden !== true)
      .map((m) => ({ type: m.type, name: translateText(m.translationKey) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return html`<section class="flex flex-col gap-4">
      <h2 class="font-semibold">
        ${translateText("scenario_editor.new_scenario")}
      </h2>
      <label class="flex flex-col gap-1">
        ${translateText("scenario_editor.name")}
        <input
          class=${INPUT}
          maxlength="29"
          .value=${this.name}
          @input=${(e: Event) =>
            (this.name = (e.target as HTMLInputElement).value)}
        />
        ${
          nameOk
            ? nothing
            : html`<span class="text-sm text-red-400" data-name-invalid>
                ${translateText("scenario_editor.name_invalid")}
              </span>`
        }
      </label>
      <div class="flex flex-wrap items-center gap-3">
        <label class="flex items-center gap-1">
          ${translateText("scenario_editor.width")}
          <input
            type="number"
            step="4"
            class="w-24 ${INPUT}"
            .value=${String(this.width)}
            @input=${(e: Event) =>
              (this.width = Number((e.target as HTMLInputElement).value))}
          />
        </label>
        <label class="flex items-center gap-1">
          ${translateText("scenario_editor.height")}
          <input
            type="number"
            step="4"
            class="w-24 ${INPUT}"
            .value=${String(this.height)}
            @input=${(e: Event) =>
              (this.height = Number((e.target as HTMLInputElement).value))}
          />
        </label>
        <button
          class=${BUTTON}
          ?disabled=${!canCreate || !sizeOk}
          @click=${() => void this.createBlank()}
        >
          ${translateText("scenario_editor.create_blank")}
        </button>
        ${
          sizeOk
            ? nothing
            : html`<p class="w-full text-sm text-red-400">
                ${translateText("scenario_editor.size_rule", {
                  max: MAX_SIDE.toLocaleString(),
                })}
              </p>`
        }
      </div>
      <div class="flex flex-wrap items-center gap-3">
        <select
          class=${INPUT}
          .value=${this.stockMap}
          @change=${(e: Event) =>
            void this.pickStockMap((e.target as HTMLSelectElement).value)}
        >
          <option value="" class="bg-gray-900">
            ${translateText("scenario_editor.pick_stock_map")}
          </option>
          ${stockMaps.map(
            (m) =>
              html`<option value=${m.type} class="bg-gray-900">
                ${m.name}
              </option>`,
          )}
        </select>
        <button
          class=${BUTTON}
          ?disabled=${!canCreate || !stockFits}
          @click=${() => void this.createFromStock()}
        >
          ${translateText("scenario_editor.create_from_stock")}
        </button>
        ${
          stock === null
            ? nothing
            : html`<p
                class="w-full text-sm ${stockFits ? "text-white/70" : "text-red-400"}"
              >
                ${translateText(
                  stockFits
                    ? "scenario_editor.stock_size"
                    : "scenario_editor.stock_too_large",
                  {
                    width: stock.width,
                    height: stock.height,
                    max: MAX_SIDE.toLocaleString(),
                  },
                )}
              </p>`
        }
      </div>
      <details class="group" data-advanced>
        ${summary(translateText("scenario_editor.advanced"))}
        <div class="mt-3 flex flex-col gap-4">
          <div class="flex flex-wrap items-center gap-3">
            <label class=${fileButton}>
              ${translateText("scenario_editor.create_from_heightmap")}
              <input
                type="file"
                accept="image/png"
                class="hidden"
                ?disabled=${!canCreate}
                @change=${(e: Event) =>
                  void this.createFromHeightmap(e.target as HTMLInputElement)}
              />
            </label>
            <p class="w-full text-sm text-white/50">
              ${translateText("scenario_editor.heightmap_hint", {
                min: MIN_SIDE,
                max: MAX_SIDE.toLocaleString(),
              })}
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <label class=${fileButton}>
              ${translateText("scenario_editor.import_file")}
              <input
                type="file"
                accept=".json,application/json"
                class="hidden"
                ?disabled=${!canCreate}
                @change=${(e: Event) =>
                  void this.createFromFile(e.target as HTMLInputElement)}
              />
            </label>
            <p class="w-full text-sm text-white/50">
              ${translateText("scenario_editor.import_file_hint")}
            </p>
          </div>
        </div>
      </details>
      ${
        this.creating || this.leaving
          ? html`<p class="text-sm text-white/70" data-creating>
              ${translateText("scenario_editor.loading")}
            </p>`
          : nothing
      }
      ${
        this.createError !== ""
          ? html`<p class="text-sm text-red-400" data-create-error>
              ${this.createError}
            </p>`
          : nothing
      }
    </section>`;
  }
}
