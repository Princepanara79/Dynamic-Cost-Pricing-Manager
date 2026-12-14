import React, { createContext, useState, useEffect } from 'react';
import api, { setAccessToken, restoreAuthSession } from '../services/api';
import { queryClient } from '../lib/queryClient';
import { toast } from 'react-hot-toast';

export const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Remove any legacy localStorage token from earlier versions
    localStorage.removeItem('token');

    const restoreSession = async () => {
      try {
        const data = await restoreAuthSession();
        const newToken = data.accessToken || data.token;
        setAccessToken(newToken);
        setToken(newToken);
        setUser(data.user);
      } catch {
        setAccessToken(null);
        setToken(null);
        setUser(null);
      } finally {
        setLoading(false);
      }
    };
    restoreSession();
  }, []);

  const login = async (email, password) => {
    try {
      const res = await api.post('/auth/login', { email, password });
      const newToken = res.data.accessToken || res.data.token;
      await queryClient.cancelQueries();
      queryClient.clear();
      setAccessToken(newToken);
      setToken(newToken);
      setUser(res.data.user);
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.error || err.message || 'Login failed');
      return false;
    }
  };

  const register = async (name, email, password, companyName) => {
    try {
      const res = await api.post('/auth/register', { name, email, password, companyName });
      const newToken = res.data.accessToken || res.data.token;
      await queryClient.cancelQueries();
      queryClient.clear();
      setAccessToken(newToken);
      setToken(newToken);
      setUser(res.data.user);
      return true;
    } catch (err) {
      console.error(err);
      toast.error(err.response?.data?.error || err.message || 'Registration failed');
      return false;
    }
  };

  const logout = async () => {
    try {
      await api.post('/auth/logout');
    } catch {
      // Ignore network errors on logout
    } finally {
      await queryClient.cancelQueries();
      queryClient.clear();
      setAccessToken(null);
      setToken(null);
      setUser(null);
    }
  };

  const isAuthenticated = !!token && !!user;

  return (
    <AuthContext.Provider value={{ user, token, isAuthenticated, login, register, logout, loading }}>
      {children}
    </AuthContext.Provider>
  );
};
