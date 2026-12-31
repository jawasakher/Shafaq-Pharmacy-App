module.exports = ({ config }) => {
  const appEnvironment = process.env.EXPO_PUBLIC_APP_ENV || 'development';
  const production = appEnvironment === 'production';
  return {
    ...config,
    extra: { ...config.extra, appEnvironment },
    runtimeVersion: { policy: 'appVersion' },
    updates: { ...config.updates, enabled: production, checkAutomatically: 'NEVER' },
  };
};
