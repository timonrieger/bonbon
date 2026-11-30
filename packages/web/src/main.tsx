import '@aws-amplify/ui-react/styles.css';
import './index.css';

import { type Theme, ThemeProvider, translations } from '@aws-amplify/ui-react';
import { Amplify } from 'aws-amplify';
import { I18n } from 'aws-amplify/utils';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Bonbon } from '@/App';

I18n.putVocabularies(translations);
I18n.putVocabulariesForLanguage('de', {
  'Create Account': 'Konto erstellen',
  'Create account': 'Konto erstellen',
  'Enter your Username': 'Benutzername eingeben',
  'Enter your username': 'Benutzername eingeben',
  'Enter your Password': 'Passwort eingeben',
  'Enter your password': 'Passwort eingeben',
  'Please confirm your Password': 'Passwort bestätigen',
  'Reset Password': 'Passwort zurücksetzen',
  'Enter your email': 'E-Mail-Adresse eingeben',
  'Enter your Email': 'E-Mail-Adresse eingeben'
});
I18n.setLanguage('de');

const theme: Theme = {
  name: 'bonbon',
  tokens: {
    components: {
      button: {
        primary: {
          backgroundColor: { value: '#000000' },
          color: { value: '#ffffff' },
          _hover: {
            backgroundColor: { value: '#1f2937' }
          },
          _focus: {
            backgroundColor: { value: '#000000' }
          }
        }
      }
    }
  }
};

Amplify.configure({
  Auth: {
    Cognito: {
      userPoolId: import.meta.env.VITE_USER_POOL_ID,
      userPoolClientId: import.meta.env.VITE_USER_POOL_CLIENT_ID
    }
  }
});

// biome-ignore lint/style/noNonNullAssertion: index.html always has #root
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider theme={theme}>
      <Bonbon />
    </ThemeProvider>
  </StrictMode>
);
