const API_URL = 'http://localhost:5000/api';

const clearAuthStorage = () => {
    try {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        localStorage.removeItem('currentSessionId');
    } catch {
        // ignore storage failures
    }
};

const parseJsonSafely = async (res) => {
    try {
        return await res.json();
    } catch {
        return null;
    }
};

const request = async (endpoint, { method, token, data } = {}) => {
    const headers = {
        'Content-Type': 'application/json',
    };

    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }

    const res = await fetch(`${API_URL}${endpoint}`, {
        method,
        headers,
        body: data ? JSON.stringify(data) : undefined,
    });

    const json = await parseJsonSafely(res);

    if (!res.ok) {
        if (res.status === 401 && typeof window !== 'undefined') {
            clearAuthStorage();
        }

        const error = new Error((json && json.message) || 'Something went wrong');
        error.status = res.status;
        throw error;
    }

    return json;
};

export const api = {
    async post(endpoint, data, token = null) {
        return request(endpoint, { method: 'POST', token, data });
    },

    async get(endpoint, token) {
        return request(endpoint, { method: 'GET', token });
    },

    async delete(endpoint, token) {
        return request(endpoint, { method: 'DELETE', token });
    }
};
