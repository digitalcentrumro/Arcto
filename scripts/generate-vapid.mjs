// Prints a new VAPID key pair for web push. Run it in your own terminal and paste the values into Railway:
//   PUBLIC_VAPID_PUBLIC_KEY = public key, VAPID_PRIVATE_KEY = private key (seal it), VAPID_SUBJECT = mailto:you@example.com
// The private key is printed only to your terminal; nothing is saved or sent anywhere.
import webpush from 'web-push';
const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`PUBLIC_VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
