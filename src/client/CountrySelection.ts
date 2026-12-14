import { html, LitElement, nothing } from "lit";
import { customElement, state } from "lit/decorators.js";
import { UserSettings } from "./UserSettings";

interface Country {
  code: string;
  name: string;
  flag: string;
}

const COUNTRIES: Country[] = [
  { code: "fr", name: "France", flag: "🇫🇷" },
  { code: "de", name: "Germany", flag: "🇩🇪" },
  { code: "gb", name: "United Kingdom", flag: "🇬🇧" },
  { code: "us", name: "United States", flag: "🇺🇸" },
  { code: "ca", name: "Canada", flag: "🇨🇦" },
  { code: "br", name: "Brazil", flag: "🇧🇷" },
  { code: "ar", name: "Argentina", flag: "🇦🇷" },
  { code: "mx", name: "Mexico", flag: "🇲🇽" },
  { code: "es", name: "Spain", flag: "🇪🇸" },
  { code: "pt", name: "Portugal", flag: "🇵🇹" },
  { code: "it", name: "Italy", flag: "🇮🇹" },
  { code: "nl", name: "Netherlands", flag: "🇳🇱" },
  { code: "be", name: "Belgium", flag: "🇧🇪" },
  { code: "ch", name: "Switzerland", flag: "🇨🇭" },
  { code: "at", name: "Austria", flag: "🇦🇹" },
  { code: "pl", name: "Poland", flag: "🇵🇱" },
  { code: "cz", name: "Czechia", flag: "🇨🇿" },
  { code: "se", name: "Sweden", flag: "🇸🇪" },
  { code: "no", name: "Norway", flag: "🇳🇴" },
  { code: "fi", name: "Finland", flag: "🇫🇮" },
  { code: "dk", name: "Denmark", flag: "🇩🇰" },
  { code: "ie", name: "Ireland", flag: "🇮🇪" },
  { code: "gr", name: "Greece", flag: "🇬🇷" },
  { code: "tr", name: "Turkey", flag: "🇹🇷" },
  { code: "ua", name: "Ukraine", flag: "🇺🇦" },
  { code: "ru", name: "Russia", flag: "🇷🇺" },
  { code: "jp", name: "Japan", flag: "🇯🇵" },
  { code: "kr", name: "South Korea", flag: "🇰🇷" },
  { code: "cn", name: "China", flag: "🇨🇳" },
  { code: "in", name: "India", flag: "🇮🇳" },
  { code: "au", name: "Australia", flag: "🇦🇺" },
  { code: "nz", name: "New Zealand", flag: "🇳🇿" },
  { code: "eg", name: "Egypt", flag: "🇪🇬" },
  { code: "za", name: "South Africa", flag: "🇿🇦" },
  { code: "ma", name: "Morocco", flag: "🇲🇦" },
  { code: "tn", name: "Tunisia", flag: "🇹🇳" },
  { code: "dz", name: "Algeria", flag: "🇩🇿" },
  { code: "sa", name: "Saudi Arabia", flag: "🇸🇦" },
  { code: "ae", name: "UAE", flag: "🇦🇪" },
  { code: "id", name: "Indonesia", flag: "🇮🇩" },
  { code: "th", name: "Thailand", flag: "🇹🇭" },
];

const COUNTRY_KEY = "grandstrategy.country";

@customElement("country-selection")
export class CountrySelection extends LitElement {
  @state() private selectedCode = localStorage.getItem(COUNTRY_KEY) ?? "";
  @state() private isOpen = !this.selectedCode;
  @state() private search = "";

  createRenderRoot() {
    return this;
  }

  private get selectedCountry(): Country | undefined {
    return COUNTRIES.find((country) => country.code === this.selectedCode);
  }

  private get filteredCountries(): Country[] {
    const query = this.search.trim().toLocaleLowerCase();
    if (!query) return COUNTRIES;
    return COUNTRIES.filter(
      (country) =>
        country.name.toLocaleLowerCase().includes(query) ||
        country.code.includes(query),
    );
  }

  private selectCountry(country: Country): void {
    this.selectedCode = country.code;
    this.search = "";
    this.isOpen = false;
    localStorage.setItem(COUNTRY_KEY, country.code);
    // The existing territory-flag setting understands country:<ISO code>.
    new UserSettings().setFlag(`country:${country.code}`);
    document.dispatchEvent(
      new CustomEvent("grandstrategy-country-selected", {
        detail: { name: country.name, code: country.code, flag: country.flag },
      }),
    );
  }

  private openSelector(): void {
    this.search = "";
    this.isOpen = true;
  }

  render() {
    const selected = this.selectedCountry;
    return html`
      <div class="flex items-center gap-2">
        ${selected
          ? html`
              <span
                class="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2 text-sm text-white"
                aria-label="Pays sélectionné : ${selected.name}"
              >
                <span class="text-xl" aria-hidden="true">${selected.flag}</span>
                <span class="font-semibold">${selected.name}</span>
              </span>
              <button
                type="button"
                class="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-sm text-white/75 transition hover:bg-white/10 hover:text-white"
                @click=${() => this.openSelector()}
              >
                Changer
              </button>
            `
          : nothing}
      </div>

      ${this.isOpen
        ? html`
            <div
              class="fixed inset-0 z-[1000] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
              role="dialog"
              aria-modal="true"
              aria-labelledby="country-selection-title"
            >
              <section
                class="flex max-h-[min(760px,92vh)] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#111923] shadow-2xl"
              >
                <header class="border-b border-white/10 px-6 py-6 sm:px-8">
                  <p class="mb-2 text-xs font-bold uppercase tracking-[0.24em] text-sky-400">
                    GRAND STRATEGY
                  </p>
                  <h2
                    id="country-selection-title"
                    class="text-2xl font-bold tracking-tight text-white sm:text-3xl"
                  >
                    Choisis ta nation
                  </h2>
                  <p class="mt-2 text-sm text-white/60">
                    Ton pays et son drapeau représenteront ton joueur dans la partie.
                    Tu pourras changer de nation plus tard.
                  </p>
                  <input
                    class="mt-5 h-11 w-full rounded-lg border border-white/10 bg-black/25 px-4 text-sm text-white outline-none transition placeholder:text-white/35 focus:border-sky-400"
                    type="search"
                    placeholder="Rechercher un pays..."
                    .value=${this.search}
                    @input=${(event: Event) => {
                      this.search = (event.target as HTMLInputElement).value;
                    }}
                    aria-label="Rechercher un pays"
                  />
                </header>

                <div class="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
                  <div class="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    ${this.filteredCountries.map(
                      (country) => html`
                        <button
                          type="button"
                          class="flex min-h-16 items-center gap-3 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-3 text-left text-white transition hover:border-sky-400/60 hover:bg-sky-400/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                          @click=${() => this.selectCountry(country)}
                        >
                          <span class="text-2xl" aria-hidden="true">${country.flag}</span>
                          <span class="min-w-0">
                            <span class="block truncate text-sm font-semibold">${country.name}</span>
                            <span class="mt-0.5 block text-[10px] uppercase tracking-widest text-white/35">${country.code}</span>
                          </span>
                        </button>
                      `,
                    )}
                  </div>
                  ${this.filteredCountries.length === 0
                    ? html`<p class="py-12 text-center text-sm text-white/50">Aucun pays trouvé.</p>`
                    : nothing}
                </div>
                <footer class="border-t border-white/10 px-6 py-3 text-center text-xs text-white/35">
                  ${COUNTRIES.length} nations disponibles · Sélection enregistrée sur cet appareil
                </footer>
              </section>
            </div>
          `
        : nothing}
    `;
  }
}
