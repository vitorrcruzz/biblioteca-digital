import {
  auth, afterLogin, loginWithGoogle, resumeSession, showLoginError
} from "./firebase-core.js";
import {
  createUserWithEmailAndPassword,
  updateProfile,
} from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";

resumeSession("register-error");

window.register = async function () {
  const name = document.getElementById("r-name").value.trim();
  const email = document.getElementById("r-email").value.trim();
  const password = document.getElementById("r-password").value;
  const errEl = document.getElementById("register-error");
  errEl.style.display = "none";

  if (!name) {
    errEl.textContent = "Informe seu nome.";
    errEl.style.display = "";
    return;
  }

  try {
    const { user } = await createUserWithEmailAndPassword(auth, email, password);
    await updateProfile(user, { displayName: name });
    await afterLogin(user);
  } catch (err) {
    showLoginError("register-error", err);
  }
};

window.loginGoogle = () => loginWithGoogle("register-error");
