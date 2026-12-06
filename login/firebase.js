import { initializeApp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js";
import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, GoogleAuthProvider, signInWithPopup, signOut } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js";
import { getFirestore, doc, getDoc, setDoc, serverTimestamp } from "https://www.gstatic.com/firebasejs/11.0.2/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyDVyt8tqU56xxnUJ8IDMWG18Wzxojp6B00",
  authDomain: "crackpacks-484f3.firebaseapp.com",
  projectId: "crackpacks-484f3",
  storageBucket: "crackpacks-484f3.firebasestorage.app",
  messagingSenderId: "141583085779",
  appId: "1:141583085779:web:8ad47f1cde509d8c52e426",
  measurementId: "G-49WTLEX53X"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const $ = id => document.getElementById(id);
let currentUser = null;
let cloudReady = false;
let saveTimer = 0;
let suppressSave = false;

function message(text, error = false) {
  $("accountMessage").textContent = text;
  $("accountMessage").style.color = error ? "#ff9b9b" : "var(--green)";
}
function localHasData(snapshot) {
  const s = snapshot?.state || {};
  return !!(s.packs || Object.keys(s.pulls || {}).length || (s.history || []).length || (s.binders || []).length);
}
function cloudDoc(uid) { return doc(db, "users", uid, "crackpacks-login-test", "main"); }
async function writeCloud(snapshot) {
  if (!currentUser) return;
  await setDoc(cloudDoc(currentUser.uid), {
    state: snapshot.state,
    selections: snapshot.selections || {},
    updatedAt: serverTimestamp(),
    schemaVersion: 1
  });
}
async function loadCloud(user) {
  await window.__crackpacksReady;
  const bridge = window.__crackpacksBridge;
  const local = bridge.getSnapshot();
  const ref = cloudDoc(user.uid);
  const snap = await getDoc(ref);
  if (!snap.exists()) {
    await writeCloud(local);
    message(localHasData(local) ? "Your existing browser progress has been backed up to your account." : "Cloud sync is ready. This browser is still available offline/local-only when signed out.");
    return;
  }
  const remote = snap.data();
  if (!localHasData(local)) {
    suppressSave = true;
    bridge.applySnapshot(remote);
    suppressSave = false;
    message("Your cloud collection and history have been loaded on this device.");
    return;
  }
  const useCloud = window.confirm("This browser already has saved Crackpacks progress, and your account also has cloud data. Press OK to load the cloud version onto this browser. Press Cancel to keep this browser's data and replace the cloud copy.");
  if (useCloud) {
    suppressSave = true;
    bridge.applySnapshot(remote);
    suppressSave = false;
    message("Cloud progress loaded on this device.");
  } else {
    await writeCloud(local);
    message("This browser's progress has been saved to the cloud account. The previous cloud copy was replaced.");
  }
}
function setSignedInUI(user) {
  $("accountToggle").textContent = user ? "Account · " + (user.displayName || user.email || "Signed in") : "Account · Local only";
  $("accountHeading").textContent = user ? "Signed in" : "Track your progress";
  $("accountStatus").textContent = user ? "Cloud sync is enabled for " + (user.email || user.uid) + "." : "Sign in to save your pulls across devices, or continue as a guest without saving.";
  $("emailSignIn").style.display = user ? "none" : "";
  $("emailSignUp").style.display = user ? "none" : "";
  $("googleSignIn").style.display = user ? "none" : "";
  $("accountEmail").style.display = user ? "none" : "";
  $("accountPassword").style.display = user ? "none" : "";
  $("signOut").style.display = user ? "" : "none";
}
$("accountToggle").addEventListener("click", () => $("accountPanel").style.display = $("accountPanel").style.display === "none" ? "block" : "none");
$("accountClose").addEventListener("click", () => $("accountPanel").style.display = "none");
$("emailSignIn").addEventListener("click", async () => {
  try { await signInWithEmailAndPassword(auth, $("accountEmail").value.trim(), $("accountPassword").value); }
  catch (e) { message(e.message, true); }
});
$("emailSignUp").addEventListener("click", async () => {
  try { await createUserWithEmailAndPassword(auth, $("accountEmail").value.trim(), $("accountPassword").value); }
  catch (e) { message(e.message, true); }
});
$("googleSignIn").addEventListener("click", async () => {
  try { const provider = new GoogleAuthProvider(); await signInWithPopup(auth, provider); }
  catch (e) { message(e.message, true); }
});
$("signOut").addEventListener("click", async () => { try { await signOut(auth); message("Signed out. Choose guest mode to continue without saving."); } catch (e) { message(e.message, true); } });

onAuthStateChanged(auth, async user => {
  currentUser = user;
  cloudReady = false;
  setSignedInUI(user);
  if (!user) { message("Choose whether to sign in or continue as a guest."); window.dispatchEvent(new CustomEvent("crackpacks:auth-state",{detail:{signedIn:false}})); return; }
  message("Checking your cloud save…");
  try {
    await loadCloud(user);
    cloudReady = true;
  } catch (e) {
    message("Signed in, but cloud sync could not load: " + e.message, true);
  }
  window.dispatchEvent(new CustomEvent("crackpacks:auth-state",{detail:{signedIn:true}}));
});
window.addEventListener("crackpacks:local-save", () => {
  if (!currentUser || !cloudReady || suppressSave) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await writeCloud(window.__crackpacksBridge.getSnapshot()); message("Saved locally and synced to your account."); }
    catch (e) { message("Saved locally; cloud sync failed: " + e.message, true); }
  }, 1200);
});
