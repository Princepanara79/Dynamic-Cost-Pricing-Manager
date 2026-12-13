import axios from 'axios';

let accessToken = null;
let refreshPromise = null;
let restorePromise = null;

export const setAccessToken = (token) => {
  accessToken = token || null;
};

export const getAccessToken = () => accessToken;

export const restoreAuthSession = () => {
  if (!restorePromise) {
    restorePromise = axios
      .post(
        '/api/auth/refresh',
        {},
        {
          withCredentials: true,
          headers: { 'X-CSRF-Token': getCsrfTokenFromCookie() }
        }
      )
      .then((res) => {
        const newToken = res.data.accessToken || res.data.token;
        setAccessToken(newToken);
        return res.data;
      })
      .finally(() => {
        setTimeout(() => {
          restorePromise = null;
        }, 500);
      });
  }
  return restorePromise;
};

export const getCsrfTokenFromCookie = () => {
  const match = document.cookie.match(/(?:^|;\s*)csrfToken=([^;]*)/);
  return match ? decodeURIComponent(match[1]) : '';
};

const api = axios.create({
  baseURL: '/api',
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

api.interceptors.request.use(
  (config) => {
    if (accessToken) {
      config.headers.Authorization = `Bearer ${accessToken}`;
    }
    const csrf = getCsrfTokenFromCookie();
    if (csrf) {
      config.headers['X-CSRF-Token'] = csrf;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const url = originalRequest?.url || '';

    const isAuthEndpoint =
      url.includes('/auth/login') ||
      url.includes('/auth/register') ||
      url.includes('/auth/refresh');

    if (error.response?.status === 401 && !originalRequest._retry && !isAuthEndpoint) {
      originalRequest._retry = true;
      try {
        if (!refreshPromise) {
          refreshPromise = axios
            .post(
              '/api/auth/refresh',
              {},
              {
                withCredentials: true,
                headers: { 'X-CSRF-Token': getCsrfTokenFromCookie() }
              }
            )
            .then((res) => {
              const newToken = res.data.accessToken || res.data.token;
              setAccessToken(newToken);
              return newToken;
            })
            .finally(() => {
              refreshPromise = null;
            });
        }

        const newToken = await refreshPromise;
        originalRequest.headers.Authorization = `Bearer ${newToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        setAccessToken(null);
        if (window.location.pathname !== '/login') {
          window.location.href = '/login';
        }
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  }
);

export default api;
