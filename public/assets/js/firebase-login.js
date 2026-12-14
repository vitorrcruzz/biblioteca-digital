import {
  auth, afterLogin, loginWithGoogle, resumeSession, showLoginError
} from "./firebase-core.js";
import {
  signInWithEmailAndPassword,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

resumeSession("login-error");

window.loginEmail = async function () {
  const email = document.getElementById("l-email").value.trim();
  const password = document.getElementById("l-password").value;
  const errEl = document.getElementById("login-error");
  errEl.style.display = "none";

  try {
    const { user } = await signInWithEmailAndPassword(auth, email, password);
    await afterLogin(user);
  } catch (err) {
    showLoginError("login-error", err);
  }
};

window.loginGoogle = () => loginWithGoogle("login-error");
