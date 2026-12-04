import { auth } from './firebase-core.js';
import {
  EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential,
  reauthenticateWithPopup, verifyBeforeUpdateEmail,
} from 'https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js';

const dialog = document.getElementById('account-auth-dialog');
const form = document.getElementById('account-auth-form');
const password = document.getElementById('account-auth-password');
const passwordLabel = document.getElementById('account-auth-password-label');
const message = document.getElementById('account-auth-error');
const submit = document.getElementById('account-auth-submit');
const cancel = document.getElementById('account-auth-cancel');
let pending = null;
let busy = false;

function errorMessage(error) {
  return ({
    'auth/wrong-password': 'Senha incorreta. Tente novamente.',
    'auth/invalid-credential': 'Não foi possível confirmar sua identidade. Confira a senha.',
    'auth/user-mismatch': 'Escolha a mesma conta Google usada neste aplicativo.',
    'auth/popup-closed-by-user': 'Confirmação cancelada. Você pode tentar novamente.',
    'auth/cancelled-popup-request': 'Confirmação cancelada.',
    'auth/popup-blocked': 'Permita a abertura da janela do Google e tente novamente.',
    'auth/too-many-requests': 'Muitas tentativas. Aguarde antes de tentar novamente.',
    'auth/network-request-failed': 'Sem conexão. Confira sua internet e tente novamente.',
    'auth/requires-recent-login': 'A confirmação expirou. Confirme sua identidade novamente.',
    'auth/email-already-in-use': 'Este e-mail já está em uso.',
    'auth/invalid-email': 'Informe um e-mail válido.',
    'auth/operation-not-allowed': 'Esta alteração não está disponível para sua conta. Entre em contato com o suporte.',
  })[error.code] || 'Não foi possível concluir. Tente novamente.';
}

function setBusy(value) {
  busy = value;
  submit.disabled = value;
  cancel.disabled = value;
  password.disabled = value;
  form.setAttribute('aria-busy', String(value));
}
function finish(value) {
  const resolve = pending?.resolve;
  pending = null;
  password.value = '';
  dialog.close();
  resolve?.(value);
}
cancel.addEventListener('click', () => { if (!busy) finish(false); });
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!busy) finish(false);
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (!pending || busy) return;
  setBusy(true);
  message.textContent = '';
  const { user, google, action } = pending;
  try {
    if (auth.currentUser?.uid !== user.uid) throw { code: 'auth/user-mismatch' };
    if (google) {
      const bridge = window.CapacitorGoogleAuth;
      if (bridge?.Capacitor?.isNativePlatform?.()) {
        const result = await bridge.FirebaseAuthentication.signInWithGoogle({ skipNativeAuth: true });
        const credential = GoogleAuthProvider.credential(result.credential?.idToken, result.credential?.accessToken);
        await reauthenticateWithCredential(user, credential);
      } else {
        const provider = new GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await reauthenticateWithPopup(user, provider);
      }
    } else {
      await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password.value));
    }
    password.value = '';
    await user.getIdToken(true);
    await action(user);
    finish(true);
  } catch (error) {
    password.value = '';
    message.textContent = error.code ? errorMessage(error) : (error.message || errorMessage(error));
  } finally { setBusy(false); }
});

export function confirmIdentity(action, description) {
  if (pending) return Promise.resolve(false);
  const user = auth.currentUser;
  if (!user) return Promise.reject(new Error('Entre novamente para continuar.'));
  const providers = user.providerData.map(item => item.providerId);
  const google = !providers.includes('password') && providers.includes('google.com');
  if (!google && !providers.includes('password')) {
    return Promise.reject(new Error('Método de confirmação indisponível. Entre em contato com o suporte.'));
  }
  passwordLabel.hidden = google;
  password.required = !google;
  password.value = '';
  message.textContent = '';
  document.getElementById('account-auth-description').textContent = description;
  submit.textContent = google ? 'Confirmar com Google' : 'Confirmar e continuar';
  return new Promise(resolve => {
    pending = { user, google, action, resolve };
    dialog.showModal();
    (google ? submit : password).focus();
  });
}

export function requestEmailChange(email) {
  return confirmIdentity(async user => {
    auth.languageCode = 'pt-BR';
    await verifyBeforeUpdateEmail(user, email);
  }, 'Confirme sua identidade para enviar a verificação ao novo e-mail. O endereço atual será mantido até você abrir o link.');
}
