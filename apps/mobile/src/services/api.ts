import Constants from 'expo-constants';
import { resolveApiConfig } from './api-config';

const extra = Constants.expoConfig?.extra ?? {};
const config = resolveApiConfig(
  process.env.EXPO_PUBLIC_APP_ENV || (extra.appEnvironment as string | undefined),
  process.env.EXPO_PUBLIC_API_URL || (extra.apiUrl as string | undefined),
  typeof __DEV__ !== 'undefined' && __DEV__,
);

export const API_BASE_URL = config.url;
export const APP_ENVIRONMENT = config.environment;
