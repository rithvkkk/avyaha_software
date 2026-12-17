import React, { useSyncExternalStore } from 'react';
import { isLoading, onLoadingChange } from '../lib/api';

/** Text for an empty list. Says "Loading..." first, so a slow connection does not look like missing data. */
export const EmptyText: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const loading = useSyncExternalStore(onLoadingChange, isLoading);
  return <>{loading ? 'Loading...' : children}</>;
};
