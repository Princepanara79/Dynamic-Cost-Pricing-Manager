import React from 'react';

export default class RouteErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="p-6 max-w-lg mx-auto mt-12 bg-white border border-red-200 rounded-lg shadow-sm text-center">
          <h2 className="text-lg font-semibold text-red-700 mb-2">Unable to load page</h2>
          <p className="text-sm text-slate-600 mb-4">
            A network or rendering error occurred while loading this view.
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 bg-indigo-600 text-white text-sm font-medium rounded-lg hover:bg-indigo-700"
          >
            Reload Application
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
