using System.Net;
using BofcBackend.Api.Common;
using BofcBackend.Api.Common.Constants;
using BofcBackend.Api.Domain.Constants;
using BofcBackend.Api.Features.MiniGame.Models;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace BofcBackend.Api.Features.MiniGame;

/// <summary>The dashboard's Keepy-Uppy mini game. Any signed-in player (the fallback policy)
/// can submit their own runs and read the leaderboard.</summary>
[ApiController]
[Route("mini-game")]
public class GameScoreController(GameScoreService service) : ControllerBase
{
    /// <summary>A one-use session for the next run; a score is only saved for a run played under one.</summary>
    [HttpPost("sessions")]
    public async Task<IActionResult> StartSession()
    {
        var session = await service.StartSessionAsync();
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.CreateOk, session);
    }

    /// <summary>Admin moderation: wipe a player's runs from the leaderboard.</summary>
    [HttpDelete("scores/players/{playerId:long}")]
    [Authorize(Roles = PlayerRoleNames.AdminOrSuperAdmin)]
    public async Task<IActionResult> DeletePlayerScores(long playerId)
    {
        var removed = await service.DeletePlayerScoresAsync(playerId);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.DeleteOk, new { removed });
    }

    [HttpPost("scores")]
    public async Task<IActionResult> Submit([FromBody] SubmitGameScoreRequest request)
    {
        var result = await service.SubmitAsync(request);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.CreateOk, result);
    }

    [HttpGet("leaderboard")]
    public async Task<IActionResult> GetLeaderboard([FromQuery] string? period)
    {
        var board = await service.GetLeaderboardAsync(period);
        return ResponseBuilder.BuildSuccessResponse(HttpStatusCode.OK, RestResponseMessage.FetchOk, board);
    }
}
