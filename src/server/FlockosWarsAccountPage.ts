import type { Express } from "express";

export function registerFlockosWarsAccountPage(app: Express): void {
  app.get("/account", (_req, res) => {
    res.status(200).type("html").send(`<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Compte FlockosWars</title>
<style>
:root{color-scheme:dark;font-family:Inter,system-ui,sans-serif;background:#101827;color:#e8edf5}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:radial-gradient(circle at 50% 0,#1d2b40,#101827 65%)}
main{width:min(100%,440px);padding:32px;border:1px solid #34445b;border-radius:22px;background:#172235;box-shadow:0 24px 80px #0006}
h1{margin:0 0 8px;font-size:28px}p{color:#b7c4d8;line-height:1.5}.mark{color:#d6a84b;font-weight:800;letter-spacing:.14em;font-size:12px}
.tabs{display:flex;gap:8px;margin:24px 0 18px}.tabs button,form button,#logout{border:0;border-radius:10px;padding:12px 15px;cursor:pointer;font-weight:700}
.tabs button{flex:1;background:#26364d;color:#b7c4d8}.tabs button[aria-pressed=true]{background:#d6a84b;color:#101827}
label{display:block;font-size:13px;color:#b7c4d8;margin:14px 0 7px}input{width:100%;padding:13px;border:1px solid #43536b;border-radius:10px;background:#101827;color:#fff;font:inherit}
form button{width:100%;margin-top:20px;background:#d6a84b;color:#101827;font-size:15px}
#logout{background:#26364d;color:#e8edf5;margin-top:12px;width:100%}
#status{min-height:24px;margin-top:18px;font-size:14px;color:#e8c878}.hidden{display:none!important}.hint{font-size:12px;color:#9eacc0}
</style></head>
<body><main>
<div class="mark">FLOCKOSWARS</div><h1>Ton compte joueur</h1>
<p>Crée ton compte pour retrouver ton profil et ta progression.</p>
<div id="auth">
<div class="tabs"><button id="loginTab" aria-pressed="true" type="button">Connexion</button><button id="registerTab" aria-pressed="false" type="button">Créer un compte</button></div>
<form id="form">
<label for="username">Nom d'utilisateur</label><input id="username" name="username" minlength="3" maxlength="24" pattern="[A-Za-z0-9_]{3,24}" autocomplete="username" required>
<label for="password">Mot de passe</label><input id="password" name="password" type="password" minlength="10" maxlength="128" autocomplete="current-password" required>
<p class="hint">3 à 24 caractères pour le pseudo. 10 caractères minimum pour le mot de passe.</p>
<button id="submit" type="submit">Se connecter</button>
</form></div>
<div id="profile" class="hidden"><p>Connecté en tant que <strong id="player"></strong>.</p><p id="progress"></p><button id="logout" type="button">Se déconnecter</button></div>
<div id="status" role="status" aria-live="polite"></div>
</main>
<script>
(() => {
 let mode = "login";
 const $ = (id) => document.getElementById(id);
 const status = (message) => $("status").textContent = message;
 const setMode = (next) => {
   mode = next;
   $("loginTab").setAttribute("aria-pressed", String(mode === "login"));
   $("registerTab").setAttribute("aria-pressed", String(mode === "register"));
   $("submit").textContent = mode === "login" ? "Se connecter" : "Créer mon compte";
   $("password").setAttribute("autocomplete", mode === "login" ? "current-password" : "new-password");
 };
 $("loginTab").addEventListener("click", () => setMode("login"));
 $("registerTab").addEventListener("click", () => setMode("register"));
 async function request(url, options = {}) {
   const response = await fetch(url, { credentials: "same-origin", headers: {"Content-Type":"application/json", ...(options.headers || {})}, ...options });
   const data = await response.json().catch(() => ({}));
   if (!response.ok) throw new Error(data.error || "Une erreur est survenue.");
   return data;
 }
 async function refresh() {
   try {
     const data = await request("/api/profile", {headers:{}});
     $("auth").classList.add("hidden"); $("profile").classList.remove("hidden");
     $("player").textContent = data.profile.display_name || data.profile.username;
     $("progress").textContent = "Niveau " + data.profile.level + " · " + data.profile.experience + " XP · " + data.profile.games_played + " parties";
     status("Profil chargé.");
   } catch (error) {
     $("auth").classList.remove("hidden"); $("profile").classList.add("hidden");
     status(error.message === "not_authenticated" ? "Connecte-toi pour continuer." : "Service de compte indisponible pour le moment.");
   }
 }
 $("form").addEventListener("submit", async (event) => {
   event.preventDefault();
   const button = $("submit"); button.disabled = true; status("Connexion en cours…");
   try {
     const data = await request("/api/auth/" + mode, {method:"POST",body:JSON.stringify({username:$("username").value,password:$("password").value})});
     $("password").value = "";
     status("Bienvenue " + data.user.username + " !");
     await refresh();
   } catch(error) {
     const messages = {username_taken:"Ce nom d'utilisateur est déjà utilisé.",invalid_username:"Pseudo invalide : 3 à 24 lettres, chiffres ou _.",invalid_password:"Le mot de passe doit contenir au moins 10 caractères.",invalid_credentials:"Pseudo ou mot de passe incorrect.",too_many_attempts:"Trop d'essais. Réessaie dans 15 minutes.",database_unavailable:"Base de données momentanément indisponible."};
     status(messages[error.message] || "Impossible de terminer l'opération.");
   } finally { button.disabled = false; }
 });
 $("logout").addEventListener("click", async () => {
   try { await request("/api/auth/logout",{method:"POST"}); status("Déconnexion effectuée."); await refresh(); }
   catch { status("Impossible de se déconnecter pour le moment."); }
 });
 refresh();
})();
</script></body></html>`);
  });
}
