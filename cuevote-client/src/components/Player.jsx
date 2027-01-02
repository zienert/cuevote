// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Julian Zienert
import React from "react";
import PropTypes from "prop-types";

export const Player = React.memo(function Player({ playerContainerRef }) {
  return <div ref={playerContainerRef} className="cv-player h-full w-full" />;
});

Player.displayName = "Player";

Player.propTypes = {
  playerContainerRef: PropTypes.object.isRequired,
};
