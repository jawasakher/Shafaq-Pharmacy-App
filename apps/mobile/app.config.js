module.exports = ({ config }) => {
  const appEnvironment = process.env.EXPO_PUBLIC_APP_ENV || 'development';
  return {
    ...config,
    extra: { ...config.extra, appEnvironment },
    runtimeVersion: { policy: 'appVersion' },
    updates: { ...config.updates, enabled: false, checkAutomatically: 'NEVER' },
  };
};
