import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';
export default tseslint.config({ignores:['dist/**','node_modules/**','coverage/**','test-results/**','supabase/functions/**']},js.configs.recommended,...tseslint.configs.recommended,{files:['src/**/*.{ts,tsx}'],plugins:{'react-hooks':hooks},rules:{'react-hooks/rules-of-hooks':'error','react-hooks/exhaustive-deps':'warn'}},{files:['service-worker/**/*.js'],languageOptions:{globals:{self:'readonly',caches:'readonly',fetch:'readonly',URL:'readonly',Promise:'readonly'}}});
